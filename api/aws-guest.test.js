// Tests for the AWS fast path (aws/guest/*, scripts/aws-deploy.mjs). No AWS calls.
import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { route, viewerIp, GUEST_ROUTES, requestFromEvent } from "../aws/guest/handler.js";
import { bedrockBody, bedrockErrorHint } from "../aws/guest/spry.js";
import { bedrockLogLines, pickModels, headerSettings, parseRedirects, viewerRequestCode } from "../scripts/aws-deploy.mjs";

const SECRET = "s3cret";
const ENV = { ORIGIN_VERIFY: SECRET, ISPRY_TABLE: "t", SPRY_BEDROCK_MODELS: "us.anthropic.claude-sonnet-a,us.anthropic.claude-sonnet-b" };

function fakeStore() {
  const counts = {};
  const calls = { waitlist: [], interest: [] };
  return {
    counts, calls,
    async bump(key) { counts[key] = (counts[key] || 0) + 1; return counts[key]; },
    async addWaitlist(row) { calls.waitlist.push(row); },
    async addInterest(row) { calls.interest.push(row); },
  };
}

function req({ method = "POST", path = "/api/spry", body, headers = {}, query = "" } = {}) {
  return {
    method,
    path,
    rawQuery: query,
    headers: {
      "x-origin-verify": SECRET,
      origin: "https://ispry.ai",
      "content-type": "application/json",
      "cloudfront-viewer-address": "203.0.113.9:51234",
      "x-ispry-viewer-host": "ispry.ai",
      ...headers,
    },
    rawBody: Buffer.from(body === undefined ? "" : typeof body === "string" ? body : JSON.stringify(body)),
  };
}

function events(list) {
  return (async function* () { for (const e of list) yield e; })();
}
const okReply = (text) => events([
  { type: "message_start" },
  { type: "content_block_delta", delta: { type: "text_delta", text } },
  { type: "message_stop" },
]);

test("requests without CloudFront's secret header are refused", async () => {
  const store = fakeStore();
  const r = await route(req({ headers: { "x-origin-verify": "wrong" }, body: { messages: [] } }), { env: ENV, store });
  assert.equal(r.status, 403);
  const r2 = await route(req({ body: {} }), { env: { ...ENV, ORIGIN_VERIFY: "" }, store });
  assert.equal(r2.status, 403, "fails closed when the secret is not configured");
});

test("POSTs from another site are refused; the CloudFront test address is allowed", async () => {
  const store = fakeStore();
  const bad = await route(req({ path: "/api/waitlist", headers: { origin: "https://evil.example" }, body: { email: "a@b.co" } }), { env: ENV, store });
  assert.equal(bad.status, 403);
  const cf = await route(req({
    path: "/api/waitlist",
    headers: { origin: "https://d111abc.cloudfront.net", "x-ispry-viewer-host": "d111abc.cloudfront.net" },
    body: { email: "a@b.co", city: "Huntingdon" },
  }), { env: ENV, store });
  assert.equal(cf.status, 200);
  assert.deepEqual(store.calls.waitlist[0], { email: "a@b.co", city: "Huntingdon", source: store.calls.waitlist[0].source });
});

test("Spry streams Bedrock text and falls back to the next model", async () => {
  const store = fakeStore();
  const tried = [];
  const invoke = async ({ modelId, body }) => {
    tried.push(modelId);
    const p = JSON.parse(body);
    assert.equal(p.anthropic_version, "bedrock-2023-05-31");
    assert.ok(p.system.length > 100);
    if (modelId.endsWith("-a")) throw Object.assign(new Error("denied"), { name: "AccessDeniedException" });
    return okReply("Hello from Spry");
  };
  const r = await route(req({ body: { messages: [{ role: "user", content: "I have a sore throat" }] } }), { env: ENV, store, invoke });
  assert.equal(r.status, 200);
  assert.equal(await r.text(), "Hello from Spry");
  assert.deepEqual(tried, ["us.anthropic.claude-sonnet-a", "us.anthropic.claude-sonnet-b"]);
  assert.ok(Object.keys(store.counts).some((k) => k.includes("#ip#")), "counts the turn by hashed IP");
  assert.ok(!Object.keys(store.counts).some((k) => k.includes("203.0.113.9")), "never stores the raw IP");
});

test("Spry marks a reply that stops early", async () => {
  const invoke = async () => events([{ type: "content_block_delta", delta: { type: "text_delta", text: "Part" } }, { type: "error", error: { type: "throttlingException" } }]);
  const r = await route(req({ body: { messages: [{ role: "user", content: "rash on my arm" }] } }), { env: ENV, store: fakeStore(), invoke });
  assert.match(await r.text(), /^Part\n\[SPRY_INCOMPLETE\]$/);
});

test("Spry answers emergencies without calling the model", async () => {
  let called = false;
  const invoke = async () => { called = true; return okReply("x"); };
  const r = await route(req({ body: { messages: [{ role: "user", content: "I have crushing chest pain and can't breathe" }] } }), { env: ENV, store: fakeStore(), invoke });
  assert.equal(r.status, 200);
  assert.match(await r.text(), /911/);
  assert.equal(called, false);
});

test("Spry daily cap per IP", async () => {
  const store = fakeStore();
  const invoke = async () => okReply("ok");
  const env = { ...ENV, SPRY_DAILY_PER_IP: "2" };
  const body = { messages: [{ role: "user", content: "cough" }] };
  for (let i = 0; i < 2; i += 1) assert.equal((await route(req({ body }), { env, store, invoke })).status, 200);
  assert.equal((await route(req({ body }), { env, store, invoke })).status, 429);
});

test("check endpoint and route table", async () => {
  const r = await route(req({ method: "GET", query: "check=1" }), { env: ENV, store: fakeStore() });
  const j = await r.json();
  assert.equal(j.ok, true);
  assert.equal(j.ai_models_set, true);
  assert.equal((await route(req({ path: "/api/nope" }), { env: ENV, store: fakeStore() })).status, 404);
  assert.deepEqual(Object.keys(GUEST_ROUTES).sort(), ["checkout", "clinician-interest", "employer-interest", "spry", "track", "waitlist"]);
});

test("employer inquiries are stored without the honeypot", async () => {
  const store = fakeStore();
  const r = await route(req({ path: "/api/employer-interest", body: { name: "Ann", organization: "Co-op", email: "ann@coop.org", note: "<b>12 staff</b>" } }), { env: ENV, store });
  assert.equal(r.status, 200);
  assert.equal(store.calls.interest[0].details.note, "b12 staff/b");
  const bot = await route(req({ path: "/api/employer-interest", body: { website: "x", name: "Bot" } }), { env: ENV, store });
  assert.equal(bot.status, 200);
  assert.equal(store.calls.interest.length, 1);
});

test("viewer IP drops the port for IPv4 and IPv6", () => {
  assert.equal(viewerIp({ "cloudfront-viewer-address": "203.0.113.9:51234" }), "203.0.113.9");
  assert.equal(viewerIp({ "cloudfront-viewer-address": "2001:db8::1:443" }), "2001:db8::1");
  assert.equal(viewerIp({}), "unknown");
});

test("Function URL events become plain requests", () => {
  const r = requestFromEvent({ rawPath: "/api/spry", rawQueryString: "check=1", headers: { Origin: "https://ispry.ai" }, requestContext: { http: { method: "get" } }, body: "e30=", isBase64Encoded: true });
  assert.equal(r.method, "GET");
  assert.equal(r.headers.origin, "https://ispry.ai");
  assert.equal(r.rawBody.toString(), "{}");
});

test("CloudFront function: clean URLs, redirects, www, and the API host header", () => {
  const code = viewerRequestCode({ "/membership": "/pricing" });
  const handler = new Function(`${code}; return handler;`)();
  const run = (uri, host = "ispry.ai", querystring = {}) => handler({ request: { uri, querystring, headers: { host: { value: host } } } });
  assert.equal(run("/").uri, "/index.html");
  assert.equal(run("/pricing").uri, "/pricing.html");
  assert.equal(run("/media/a.webp").uri, "/media/a.webp");
  assert.equal(run("/membership").headers.location.value, "/pricing");
  assert.equal(run("/membership/").statusCode, 301);
  assert.equal(run("/pricing", "www.ispry.ai").headers.location.value, "https://ispry.ai/pricing");
  const utm = { utm_source: { value: "fb" }, ref: { value: "", multiValue: [{ value: "a" }, { value: "b" }] } };
  assert.equal(run("/pricing", "www.ispry.ai", utm).headers.location.value, "https://ispry.ai/pricing?utm_source=fb&ref=a&ref=b");
  assert.equal(run("/membership", "ispry.ai", { s: { value: "google" } }).headers.location.value, "/pricing?s=google");
  assert.equal(run("/pricing/").headers.location.value, "/pricing");
  const api = run("/api/spry", "d1.cloudfront.net");
  assert.equal(api.uri, "/api/spry");
  assert.equal(api.headers["x-ispry-viewer-host"].value, "d1.cloudfront.net");
});

test("deploy settings come from the free site's _headers and _redirects", () => {
  const h = headerSettings("/*\n  Content-Security-Policy: default-src 'self'\n  Permissions-Policy: camera=()\n/media/*\n  Cache-Control: public, max-age=31536000, immutable\n/404.html\n  X-Robots-Tag: noindex\n");
  assert.equal(h.csp, "default-src 'self'");
  assert.deepEqual(h.immutable, ["media/*"]);
  assert.deepEqual(parseRedirects("/a /b 301\n# c\n/x/* /y 301\n"), { "/a": "/b" });
});

test("model picker prefers newest US Claude Sonnet profiles, then Haiku", () => {
  const ids = [
    "us.anthropic.claude-sonnet-4-20250514-v1:0",
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "global.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "us.anthropic.claude-haiku-4-5-20251001-v1:0",
    "us.meta.llama3-70b",
  ];
  assert.deepEqual(pickModels(ids), [
    "us.anthropic.claude-sonnet-4-5-20250929-v1:0",
    "us.anthropic.claude-sonnet-4-20250514-v1:0",
    "us.anthropic.claude-haiku-4-5-20251001-v1:0",
  ]);
});

test("model picker tries Sonnet 4.6 before newer models an account may not have", () => {
  assert.deepEqual(pickModels(["us.anthropic.claude-sonnet-5-6", "us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-sonnet-4-6", "us.anthropic.claude-haiku-5-5", "global.anthropic.claude-sonnet-4-6"]), [
    "us.anthropic.claude-sonnet-4-6", "us.anthropic.claude-sonnet-5-6", "us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-haiku-5-5",
  ]);
  const b = JSON.parse(bedrockBody("us.anthropic.claude-sonnet-4-6", { system: "s", messages: [] }));
  assert.equal(b.temperature, 0.4);
  assert.ok(!("output_config" in b));
});

test("AWS template keeps the security basics", () => {
  const t = readFileSync(new URL("../aws/template.yaml", import.meta.url), "utf8");
  assert.match(t, /x-origin-verify/);
  assert.match(t, /BlockPublicPolicy: true/);
  assert.match(t, /aws:SecureTransport/);
  assert.match(t, /RetentionInDays: 30/);
  assert.doesNotMatch(t, /anthropic\.com/, "no direct Anthropic API calls on AWS");
});

test("Bedrock request leaves out settings Claude 5.x rejects", () => {
  for (const id of ["us.anthropic.claude-sonnet-5-6", "us.anthropic.claude-sonnet-5-5", "us.anthropic.claude-haiku-5-5"]) {
    const b = JSON.parse(bedrockBody(id, { system: "s", messages: [] }));
    for (const k of ["temperature", "top_p", "top_k", "thinking"]) assert.ok(!(k in b), `${id} must not send ${k}`);
    assert.deepEqual(b.output_config, { effort: "low" });
    assert.ok(b.max_tokens >= 4000, "room for thinking plus the reply");
  }
  assert.ok(!("output_config" in JSON.parse(bedrockBody("us.anthropic.claude-sonnet-4-5-20250929-v1:0", { system: "s", messages: [] }))));
  assert.ok(!("output_config" in JSON.parse(bedrockBody("us.anthropic.claude-sonnet-4-20250514-v1:0", { system: "s", messages: [] }))));
});

test("Spry flags a reply cut off by length or declined", async () => {
  for (const stop_reason of ["max_tokens", "refusal"]) {
    const invoke = async () => events([
      { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "hidden" } },
      { type: "content_block_delta", delta: { type: "text_delta", text: "Part" } },
      { type: "message_delta", delta: { stop_reason } },
      { type: "message_stop" },
    ]);
    const r = await route(req({ body: { messages: [{ role: "user", content: "rash on my arm" }] } }), { env: ENV, store: fakeStore(), invoke });
    assert.equal(await r.text(), "Part\n[SPRY_INCOMPLETE]");
  }
});

test("Bedrock errors are logged as a fixed label, never the message", async () => {
  const lines = [];
  const orig = console.error;
  console.error = (s) => lines.push(s);
  try {
    const invoke = async () => { throw Object.assign(new Error("temperature not allowed: rash on my arm"), { name: "ValidationException", $metadata: { httpStatusCode: 400 } }); };
    const r = await route(req({ body: { messages: [{ role: "user", content: "rash on my arm" }] } }), { env: ENV, store: fakeStore(), invoke });
    assert.equal(r.status, 502);
  } finally { console.error = orig; }
  assert.match(lines[0], /ValidationException status=400 hint=request-setting-rejected$/);
  assert.ok(!lines.join().includes("rash"));
  assert.equal(bedrockErrorHint(new Error("Model use case details have not been submitted")), "use-case-form-missing");
  assert.equal(bedrockErrorHint(new Error("not authorized to perform: aws-marketplace:Subscribe")), "marketplace-subscription-missing");
  assert.equal(bedrockErrorHint(new Error("anthropic.claude-sonnet-5-6 is not available for this account.")), "model-not-offered-to-this-account");
  assert.equal(bedrockErrorHint(new Error("Operation not allowed")), "account-not-enabled-for-bedrock");
  assert.equal(bedrockErrorHint(new Error("The provided model identifier is invalid.")), "invalid-model-id");
  assert.equal(bedrockErrorHint(new Error("Malformed input request: #/x, please reformat your input")), "malformed-request");
  assert.equal(bedrockErrorHint(new Error("anything else")), "other");
  assert.deepEqual(bedrockLogLines(["2026 id ERROR spry bedrock unavailable: m X status=400 hint=other\n", "2027 id ERROR spry bedrock unavailable: m X status=400 hint=other\n", "START"]), ["spry bedrock unavailable: m X status=400 hint=other"]);
});
