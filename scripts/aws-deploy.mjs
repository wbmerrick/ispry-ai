#!/usr/bin/env node
// Deploys the free site to AWS (docs/aws-fast-path.md). Run by
// .github/workflows/aws-deploy.yml after `node scripts/build-free-site.mjs`.
//
//   node scripts/aws-deploy.mjs deploy     bundle, deploy stack, upload pages, smoke test
//
// Needs AWS credentials (the GitHub OIDC deploy role), the AWS CLI, and
// esbuild + @aws-sdk/client-bedrock-runtime + @aws-sdk/client-dynamodb installed.
// Prints no secrets and no request bodies.

import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const DIST = path.join(root, "dist-free");
const STACK = "ispry-site";

/** Parse a Cloudflare-style _headers file into { pattern: { header: value } }. */
export function parseHeadersFile(text) {
  const out = {};
  let cur = null;
  for (const line of String(text).split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) { cur = line.trim(); out[cur] ||= {}; continue; }
    const i = line.indexOf(":");
    if (cur && i > 0) out[cur][line.slice(0, i).trim().toLowerCase()] = line.slice(i + 1).trim();
  }
  return out;
}

/** Site-wide CSP and Permissions-Policy, plus the paths that get a year-long immutable cache. */
export function headerSettings(text) {
  const h = parseHeadersFile(text);
  const all = h["/*"] || {};
  if (!all["content-security-policy"]) throw new Error("_headers has no site-wide Content-Security-Policy");
  const immutable = Object.entries(h)
    .filter(([p, v]) => p !== "/*" && /immutable/.test(v["cache-control"] || ""))
    .map(([p]) => p.replace(/^\//, ""));
  return { csp: all["content-security-policy"], permissions: all["permissions-policy"] || "", immutable };
}

/** _redirects lines "from to 301" → { from: to }. Only exact paths (the free site has no wildcards). */
export function parseRedirects(text) {
  const map = {};
  for (const line of String(text).split("\n")) {
    const [from, to] = line.trim().split(/\s+/);
    if (from && to && from.startsWith("/") && !from.includes("*") && !line.trim().startsWith("#")) map[from] = to;
  }
  return map;
}

/** The CloudFront Function source with the redirects filled in. */
export function viewerRequestCode(redirects) {
  const src = readFileSync(path.join(root, "aws/guest/viewer-request.js"), "utf8");
  const line = "var REDIRECTS = {};";
  if (!src.includes(line)) throw new Error("viewer-request.js lost its REDIRECTS line");
  const code = src.replace(line, `var REDIRECTS = ${JSON.stringify(redirects)};`)
    .split("\n").filter((l) => !l.trim().startsWith("//")).join("\n");
  if (Buffer.byteLength(code) > 4000) throw new Error("viewer-request code too large for a stack parameter");
  return code;
}

/**
 * Pick Spry's Bedrock models, in the order to try them. Sonnet 4.6 first: AWS does not
 * offer the newest Claude models to every account ("not available for this account"),
 * listing a profile does not mean the account can call it, and a fixed first choice keeps
 * Spry's clinical behavior from changing by itself when AWS unlocks a newer model.
 * Then the two newest Sonnets, then the newest Haiku.
 */
export function pickModels(profileIds) {
  const ids = [...new Set(profileIds)].filter((id) => /anthropic\.claude/.test(id));
  const us = ids.filter((id) => id.startsWith("us."));
  const pool = us.length ? us : ids;
  const byFamily = (f) => pool.filter((id) => id.includes(`claude-${f}`)).sort().reverse();
  const first = pool.filter((id) => /claude-sonnet-4-6(?!\d)/.test(id)).slice(0, 1);
  return [...new Set([...first, ...byFamily("sonnet").slice(0, 2), ...byFamily("haiku").slice(0, 1)])];
}

const aws = (args, opts = {}) => execFileSync("aws", args, { encoding: "utf8", stdio: ["ignore", "pipe", "inherit"], ...opts });

async function bundle() {
  const { build } = await import("esbuild");
  const out = path.join(root, "build/aws-guest");
  rmSync(out, { recursive: true, force: true });
  mkdirSync(out, { recursive: true });
  await build({
    entryPoints: [path.join(root, "aws/guest/handler.js")],
    outfile: path.join(out, "index.mjs"),
    bundle: true,
    platform: "node",
    target: "node22",
    format: "esm",
    sourcemap: true,
    minify: true,
    banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" },
    logLevel: "warning",
  });
}

function stackOutputs() {
  const j = JSON.parse(aws(["cloudformation", "describe-stacks", "--stack-name", STACK, "--output", "json"]));
  return Object.fromEntries((j.Stacks[0].Outputs || []).map((o) => [o.OutputKey, o.OutputValue]));
}

async function smoke(domain) {
  const base = `https://${domain}`;
  const fails = [];
  const page = await fetch(`${base}/pricing`);
  const html = await page.text();
  if (page.status !== 200 || !html.includes("$275")) fails.push(`/pricing ${page.status}`);
  const check = await (await fetch(`${base}/api/spry?check=1`)).json().catch(() => ({}));
  if (!check.ok || !check.ai_models_set || !check.database) fails.push(`/api/spry check ${JSON.stringify(check)}`);
  // One real round trip through Bedrock with a non-medical greeting (no patient data).
  const r = await fetch(`${base}/api/spry`, {
    method: "POST",
    headers: { "content-type": "application/json", origin: base },
    body: JSON.stringify({ messages: [{ role: "user", content: "Hi, I'm testing the website. Just say hello." }] }),
  });
  const reply = await r.text();
  if (r.status !== 200 || !reply.trim() || reply.includes("[SPRY_INCOMPLETE]")) fails.push(`/api/spry POST ${r.status} (${reply.length} chars)`);
  const direct = await fetch(`${base}/api/waitlist`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" });
  if (direct.status !== 403) fails.push(`/api/waitlist without Origin should be 403, got ${direct.status}`);
  return fails;
}

/** Spry's own error lines from the Lambda log: model, error name, status, label. Never chat text. */
export function bedrockLogLines(messages) {
  const lines = messages.map((m) => (/spry bedrock [^\r\n]*/.exec(String(m)) || [""])[0].trim()).filter(Boolean);
  return [...new Set(lines)].slice(-10);
}

function printBedrockErrors(since) {
  try {
    const out = JSON.parse(aws(["logs", "filter-log-events", "--log-group-name", "/aws/lambda/ispry-guest-api",
      "--start-time", String(since), "--filter-pattern", '"spry bedrock"', "--query", "events[].message", "--output", "json"]));
    const lines = bedrockLogLines(out || []);
    console.error(lines.length ? `Bedrock said:\n- ${lines.join("\n- ")}` : "No Bedrock errors in the server log.");
  } catch (e) {
    console.error(`Could not read the server log: ${e?.name || "Error"}`);
  }
}

async function deploy() {
  const account = aws(["sts", "get-caller-identity", "--query", "Account", "--output", "text"]).trim();
  const headers = headerSettings(readFileSync(path.join(DIST, "_headers"), "utf8"));
  const code = viewerRequestCode(parseRedirects(readFileSync(path.join(DIST, "_redirects"), "utf8")));

  let models = String(process.env.SPRY_BEDROCK_MODELS || "").trim();
  if (!models) {
    const ids = JSON.parse(aws(["bedrock", "list-inference-profiles", "--type-equals", "SYSTEM_DEFINED", "--max-results", "1000",
      "--query", "inferenceProfileSummaries[?status=='ACTIVE'].inferenceProfileId", "--output", "json"]));
    models = pickModels(ids).join(",");
  }
  if (!models) throw new Error("No Claude inference profiles found in Bedrock. Is model access turned on?");
  console.log(`Spry models: ${models}`);

  await bundle();
  aws(["cloudformation", "package", "--template-file", "aws/template.yaml", "--s3-bucket", `ispry-deploy-${account}`,
    "--s3-prefix", "lambda", "--output-template-file", "build/packaged.yaml"], { cwd: root });

  const params = [
    `ViewerRequestCode=${code}`,
    `ContentSecurityPolicy=${headers.csp}`,
    `PermissionsPolicy=${headers.permissions}`,
    `SpryBedrockModels=${models}`,
  ];
  if (process.env.ISPRY_CERT_ARN) params.push(`CertificateArn=${process.env.ISPRY_CERT_ARN}`, `DomainAliases=${process.env.ISPRY_ALIASES || "ispry.ai,www.ispry.ai"}`);
  execFileSync("aws", ["cloudformation", "deploy", "--template-file", "build/packaged.yaml", "--stack-name", STACK,
    "--capabilities", "CAPABILITY_NAMED_IAM", "--no-fail-on-empty-changeset", "--parameter-overrides", ...params],
  { cwd: root, stdio: "inherit" });

  const out = stackOutputs();
  const bucket = `s3://${out.SiteBucketName}`;
  const pageCache = "public, max-age=0, s-maxage=86400, must-revalidate";
  const skip = ["_headers", "_redirects"];
  const excl = (list) => list.flatMap((p) => ["--exclude", p]);
  execFileSync("aws", ["s3", "sync", DIST, bucket, "--delete", "--cache-control", pageCache, ...excl([...skip, ...headers.immutable])], { stdio: "inherit" });
  if (headers.immutable.length) {
    execFileSync("aws", ["s3", "sync", DIST, bucket, "--cache-control", "public, max-age=31536000, immutable",
      "--exclude", "*", ...headers.immutable.flatMap((p) => ["--include", p])], { stdio: "inherit" });
  }
  aws(["cloudfront", "create-invalidation", "--distribution-id", out.DistributionId, "--paths", "/*"]);
  console.log(`Deployed. Test address: https://${out.DistributionDomain}`);

  const smokeStart = Date.now();
  let fails = [];
  for (let i = 0; i < 6; i += 1) {
    fails = await smoke(out.DistributionDomain).catch((e) => [String(e?.message || e)]);
    if (!fails.length) break;
    await new Promise((r) => setTimeout(r, 20000));
  }
  if (fails.length) {
    console.error(`Smoke test failed:\n- ${fails.join("\n- ")}`);
    printBedrockErrors(smokeStart);
    process.exit(1);
  }
  console.log("Smoke test passed: pages, Spry check, one Bedrock reply, origin guard.");
}

if (process.argv[2] === "deploy") {
  deploy().catch((e) => { console.error(e?.message || e); process.exit(1); });
}
