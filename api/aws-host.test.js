import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import * as cdk from "aws-cdk-lib";
import { Template } from "aws-cdk-lib/assertions";
import { IsprySiteStack } from "../aws/cdk/stack.js";
import {
  FUNCTION_LIMIT,
  immutablePathPatterns,
  publicPaths,
  runFunction,
  shortSecurityHeaders,
  viewerRequestCode,
  viewerResponseCode,
} from "../aws/edge.js";
import { PARAMETER_NAMES, parameterPath } from "../aws/parameters.js";
import { SCHEDULES } from "../aws/schedules.js";
import { applyParameterList } from "../aws/secrets.js";
import { handleRequest } from "../aws/serve.js";

const root = path.join(import.meta.dirname, "..");

test("edge functions stay under the CloudFront size limit and follow vercel.json", async () => {
  const files = await publicPaths();
  const requestCode = viewerRequestCode(files);
  const responseCode = viewerResponseCode();
  assert.ok(Buffer.byteLength(requestCode) < FUNCTION_LIMIT, String(Buffer.byteLength(requestCode)));
  assert.ok(Buffer.byteLength(responseCode) < FUNCTION_LIMIT, String(Buffer.byteLength(responseCode)));
  assert.ok(immutablePathPatterns().length < 23);

  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  for (const rule of vercel.redirects) {
    const out = runFunction(requestCode, { request: { uri: rule.source, querystring: {}, headers: {} } });
    assert.equal(out.statusCode, 308, rule.source);
    assert.equal(out.headers.location.value, rule.destination);
  }
  const withQuery = runFunction(requestCode, {
    request: { uri: "/pricing", querystring: { ref: { value: "a b" } }, headers: {} },
  });
  assert.equal(withQuery.headers.location.value, "/pricing.html?ref=a%20b");

  const home = runFunction(requestCode, { request: { uri: "/", querystring: {}, headers: {} } });
  assert.equal(home.uri, "/index.html");
  const missing = runFunction(requestCode, { request: { uri: "/not-a-page", querystring: {}, headers: {} } });
  assert.equal(missing.uri, "/404.html");
  assert.equal(missing.headers["x-ispry-not-found"].value, "1");

  const csp = vercel.headers[0].headers.find((header) => header.key === "Content-Security-Policy").value;
  assert.ok(responseCode.includes(csp));
  const page = runFunction(responseCode, {
    request: { uri: "/index.html", headers: {} },
    response: { statusCode: 200, headers: { "content-type": { value: "text/html" } } },
  });
  assert.equal(page.headers["content-security-policy"].value, csp);
  const notFound = runFunction(responseCode, {
    request: { uri: "/404.html", headers: { "x-ispry-not-found": { value: "1" } } },
    response: { statusCode: 200, headers: {} },
  });
  assert.equal(notFound.statusCode, 404);
  assert.equal(notFound.headers["x-robots-tag"].value, "noindex");

  assert.equal(SCHEDULES.map((job) => job.cron).join(" "), "cron(0/15 * * * ? *) cron(0 14 * * ? *)");
  const hsts = shortSecurityHeaders().find((header) => header.key === "Strict-Transport-Security");
  assert.match(hsts.value, /max-age=63072000/);
});

test("local adapter serves the home page, health, the $75 checkout, and redirects", async () => {
  const home = await handleRequest({ method: "GET", url: "/" });
  assert.equal(home.status, 200);
  const html = home.body.toString("utf8");
  assert.match(html, /Spry/);
  assert.match(html, /\$75/);
  assert.match(html, /\$125/);
  assert.equal(home.headers["content-security-policy"].includes("default-src 'self'"), true);
  assert.equal(home.headers["x-content-type-options"], "nosniff");
  assert.equal(home.headers["strict-transport-security"], undefined);

  const health = await handleRequest({ method: "GET", url: "/api/health" });
  assert.equal(health.status, 200);
  const healthBody = JSON.parse(health.body.toString("utf8"));
  assert.equal(healthBody.status, "ok");
  assert.equal(JSON.stringify(healthBody).includes("sk_"), false);

  const checkout = await handleRequest({ method: "GET", url: "/api/checkout" });
  assert.equal(checkout.status, 200);
  const checkoutBody = JSON.parse(checkout.body.toString("utf8"));
  assert.equal(checkoutBody.visit_price_usd, 75);
  assert.match(checkoutBody.signup_url, /^https:\/\/buy\.stripe\.com\//);

  const pricing = await handleRequest({ method: "GET", url: "/pricing" });
  assert.equal(pricing.status, 308);
  assert.equal(pricing.headers.location, "/pricing.html");

  const pricingPage = await handleRequest({ method: "GET", url: "/pricing.html" });
  assert.equal(pricingPage.status, 200);
  assert.match(pricingPage.body.toString("utf8"), /<html/i);

  const missing = await handleRequest({ method: "GET", url: "/not-a-real-page" });
  assert.equal(missing.status, 404);
  assert.match(missing.body.toString("utf8"), /Page not found/);
  assert.equal(missing.headers["x-robots-tag"], "noindex");

  const video = await handleRequest({ method: "HEAD", url: "/media/how-ispry-works.mp4" });
  assert.equal(video.status, 200);
  assert.equal(video.headers["content-type"], "video/mp4");
  assert.match(video.headers["cache-control"], /immutable/);
  assert.equal(video.body.length, 0);
});

test("parameter names in the checklist match the catalog, and values are not overwritten", async () => {
  const doc = await readFile(path.join(root, "docs/aws-deploy.md"), "utf8");
  const mentioned = [...doc.matchAll(/\/ispry\/([A-Z][A-Z0-9_]*)/g)].map((match) => match[1]);
  assert.deepEqual([...new Set(mentioned)].sort(), [...PARAMETER_NAMES].sort());
  for (const name of PARAMETER_NAMES) assert.ok(doc.includes(parameterPath(name)), name);

  const env = { AI_GATEWAY_API_KEY: "already" };
  const applied = applyParameterList(env, [
    { Name: "/ispry/AI_GATEWAY_API_KEY", Value: "from-ssm" },
    { Name: "/ispry/CRON_SECRET", Value: "cron-value" },
    { Name: "/ispry/lowercase", Value: "nope" },
    { Name: "/ispry/EMPTY", Value: "" },
  ]);
  assert.equal(applied, 1);
  assert.equal(env.AI_GATEWAY_API_KEY, "already");
  assert.equal(env.CRON_SECRET, "cron-value");
  assert.equal(env.lowercase, undefined);

  const workflow = await readFile(path.join(root, ".github/workflows/aws-deploy.yml"), "utf8");
  for (const name of ["AWS_DOMAIN", "AWS_CERTIFICATE_ARN", "AWS_GITHUB_OIDC_PROVIDER_ARN"]) {
    assert.ok(doc.includes(name), name);
    assert.ok(workflow.includes(`vars.${name}`), name);
    assert.ok(workflow.includes(`--context`), name);
  }
  assert.match(workflow, /githubOidcProviderArn=\$\{AWS_GITHUB_OIDC_PROVIDER_ARN\}/);
});

test("the CDK stack is S3, CloudFront, Lambda, Scheduler, and GitHub OIDC", async () => {
  const app = new cdk.App();
  const stack = new IsprySiteStack(app, "IsprySite", {
    env: { account: "123456789012", region: "us-east-2" },
    githubRepo: "example/ispry-ai",
  });
  const template = Template.fromStack(stack);
  template.hasResourceProperties("AWS::S3::Bucket", {
    PublicAccessBlockConfiguration: {
      BlockPublicAcls: true,
      BlockPublicPolicy: true,
      IgnorePublicAcls: true,
      RestrictPublicBuckets: true,
    },
  });
  template.hasResourceProperties("AWS::Lambda::Url", {
    AuthType: "NONE",
    InvokeMode: "RESPONSE_STREAM",
  });
  const functions = template.findResources("AWS::Lambda::Function");
  const envs = Object.values(functions).map((resource) => resource.Properties?.Environment?.Variables || {});
  const apiEnv = envs.find((item) => item.ISPRY_REQUIRE_EDGE_SECRET === "1");
  const cronEnv = envs.find((item) => item.ISPRY_SSM_PREFIX === "/ispry/" && !item.ISPRY_REQUIRE_EDGE_SECRET);
  assert.equal(apiEnv.ISPRY_SSM_PREFIX, "/ispry/");
  assert.equal(cronEnv.ISPRY_SSM_PREFIX, "/ispry/");
  assert.equal(JSON.stringify(envs).includes("ISPR_SSM_PREFIX"), false);
  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(0/15 * * * ? *)",
    ScheduleExpressionTimezone: "UTC",
  });
  template.hasResourceProperties("AWS::Scheduler::Schedule", {
    ScheduleExpression: "cron(0 14 * * ? *)",
  });
  const json = JSON.stringify(template.toJSON());
  assert.ok(json.includes("X-Ispry-Edge-Secret"));
  assert.ok(json.includes("b689b0a8-53d0-40ab-baf2-68738e2966ac"));
  assert.ok(json.includes("repo:example/ispry-ai:ref:refs/heads/cursor/ispry-ai-site"));
  assert.ok(json.includes("default-src 'self'"));
  assert.ok(json.includes("/ispry/"));
  template.hasResourceProperties("AWS::CloudFront::ResponseHeadersPolicy", {
    ResponseHeadersPolicyConfig: {
      SecurityHeadersConfig: {
        ContentTypeOptions: { Override: true },
        FrameOptions: { FrameOption: "DENY", Override: true },
        StrictTransportSecurity: { AccessControlMaxAgeSec: 63072000, IncludeSubdomains: true, Preload: true },
      },
    },
  });
  assert.equal(json.includes("sk_live"), false);
  assert.equal(json.includes("whsec_"), false);
  assert.throws(() => new IsprySiteStack(new cdk.App(), "BadRepo", {
    env: { account: "123456789012", region: "us-east-2" },
    githubRepo: "not a repo",
  }));

  const assembly = app.synth();
  const bundles = [];
  for (const name of await readdir(assembly.directory)) {
    const index = path.join(assembly.directory, name, "index.js");
    try {
      const text = await readFile(index, "utf8");
      if (text.includes("GetParametersByPath")) bundles.push(index);
    } catch {
      /* not this asset */
    }
  }
  assert.equal(bundles.length, 1);
  const source = await readFile(bundles[0], "utf8");
  assert.match(source, /streamifyResponse/);
  assert.match(source, /GetParametersByPath/);
  assert.doesNotMatch(source, /whsec_supersecretvalue|whsec_test/);
  const require = createRequire(import.meta.url);
  const bundled = require(bundles[0]);
  assert.equal(typeof bundled.handler, "function");
  const health = await bundled.handler({
    rawPath: "/api/health",
    rawQueryString: "",
    headers: {},
    requestContext: { http: { method: "GET", path: "/api/health", sourceIp: "203.0.113.9" } },
  });
  assert.equal(health.statusCode, 200);
  assert.equal(JSON.parse(Buffer.from(health.body, "base64").toString()).status, "ok");
});
