import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { cloudFrontViewerIp, ROUTES, SCHEDULES, dispatch, handler, parseBody, requestFromEvent, routeName } from "../aws/lambda.js";
import { clientIp } from "./_lib/guard.js";

const root = path.join(import.meta.dirname, "..");

function urlEvent({ method = "GET", path: p = "/api/x", query = "", headers = {}, body, base64 = false } = {}) {
  return {
    rawPath: p,
    rawQueryString: query,
    headers,
    body,
    isBase64Encoded: base64,
    requestContext: { http: { method, path: p, sourceIp: "203.0.113.9" } },
  };
}

test("every API file has a Lambda route, and nothing else does", async () => {
  const files = (await readdir(path.join(root, "api")))
    .filter((n) => n.endsWith(".js") && !n.endsWith(".test.js"))
    .map((n) => n.replace(/\.js$/, ""))
    .sort();
  assert.deepEqual(Object.keys(ROUTES).sort(), files);
  assert.equal(routeName("/api/track"), "track");
  assert.equal(routeName("/api/../etc"), "");
  assert.equal(routeName("/api/nope"), "");
});

test("Lambda schedules match the Vercel crons", async () => {
  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  assert.deepEqual(SCHEDULES.map((s) => s.path).sort(), vercel.crons.map((c) => c.path).sort());
});

test("bodies parse like Vercel; bad JSON stays a string", () => {
  assert.deepEqual(parseBody(Buffer.from('{"a":1}'), "application/json"), { a: 1 });
  assert.equal(parseBody(Buffer.from("{bad"), "application/json"), "{bad");
  assert.deepEqual(parseBody(Buffer.from("a=1&b=2"), "application/x-www-form-urlencoded"), { a: "1", b: "2" });
  assert.equal(parseBody(Buffer.alloc(0), "application/json"), undefined);
});

test("a Node-style handler gets req/res and its response comes back", async () => {
  let seen;
  const routes = {
    track: async () => ({
      default(req, res) {
        seen = req;
        res.statusCode = 201;
        res.setHeader("Content-Type", "application/json");
        res.end(JSON.stringify({ ok: true, got: req.body.source }));
      },
    }),
  };
  const out = await handler(urlEvent({
    method: "POST", path: "/api/track", query: "a=1",
    headers: { Origin: "https://ispry.ai", "Content-Type": "application/json" },
    body: JSON.stringify({ source: "tiktok" }),
  }), {}, { routes });
  assert.equal(out.statusCode, 201);
  assert.deepEqual(JSON.parse(Buffer.from(out.body, "base64").toString()), { ok: true, got: "tiktok" });
  assert.equal(seen.headers.origin, "https://ispry.ai");
  assert.equal(seen.query.a, "1");
  assert.equal(seen.url, "/api/track?a=1");
  assert.equal(seen.headers["x-forwarded-for"], "203.0.113.9");
});

test("a Web-style handler gets the exact raw body (webhook signatures)", async () => {
  const raw = '{"id":"evt_1",  "spaced": true}';
  let got = "";
  const routes = {
    "stripe-webhook": async () => ({
      async POST(request) { got = await request.text(); return new Response("ok", { status: 200 }); },
    }),
  };
  const out = await handler(urlEvent({ method: "POST", path: "/api/stripe-webhook", body: Buffer.from(raw).toString("base64"), base64: true,
    headers: { "content-type": "application/json" } }), {}, { routes });
  assert.equal(got, raw);
  assert.equal(out.statusCode, 200);
  const wrong = await handler(urlEvent({ method: "PUT", path: "/api/stripe-webhook" }), {}, { routes });
  assert.equal(wrong.statusCode, 405);
});

test("unknown paths are 404; schedules carry the cron secret", async () => {
  const out = await handler(urlEvent({ path: "/api/secret-admin" }), {}, { routes: {} });
  assert.equal(out.statusCode, 404);
  const req = requestFromEvent({ source: "aws.events", ispryPath: "/api/stale-queue" }, { CRON_SECRET: "s3" });
  assert.equal(req.path, "/api/stale-queue");
  assert.equal(req.headers.authorization, "Bearer s3");
});

test("rate-limit IP is CloudFront-Viewer-Address, not a spoofed forwarded header", async () => {
  assert.equal(cloudFrontViewerIp("198.51.100.10:46532"), "198.51.100.10");
  assert.equal(cloudFrontViewerIp("[2001:db8::10]:443"), "2001:db8::10");
  let seen;
  const routes = {
    health: async () => ({
      default(req, res) {
        seen = req;
        res.end("ok");
      },
    }),
  };
  await handler(urlEvent({
    path: "/api/health",
    headers: {
      "x-forwarded-for": "1.2.3.4",
      "x-real-ip": "1.2.3.4",
      "cloudfront-viewer-address": "203.0.113.50:46532",
    },
  }), {}, { routes, skipSecrets: true });
  assert.equal(seen.headers["x-real-ip"], "203.0.113.50");
  assert.equal(clientIp(seen), "203.0.113.50");

  await handler(urlEvent({
    path: "/api/health",
    headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4" },
  }), {}, { routes, skipSecrets: true });
  assert.equal(seen.headers["x-real-ip"], "203.0.113.9");
  assert.equal(seen.headers["x-forwarded-for"], "1.2.3.4");
  assert.equal(clientIp(seen), "203.0.113.9");
});

test("function URL calls need the CloudFront secret; schedules and sign-in tokens do not", async () => {
  const env = { ISPRY_REQUIRE_EDGE_SECRET: "1", ISPRY_EDGE_SECRET: "edge-secret-value" };
  let seen;
  const routes = {
    health: async () => ({
      default(req, res) {
        seen = req;
        res.end("ok");
      },
    }),
  };
  const denied = await handler(urlEvent({
    path: "/api/health",
    headers: { authorization: "Bearer patient-token", "x-ispry-edge-secret": "wrong" },
  }), {}, { routes, env, skipSecrets: true });
  assert.equal(denied.statusCode, 403);
  assert.equal(JSON.parse(Buffer.from(denied.body, "base64").toString()).error, "forbidden");

  const allowed = await handler(urlEvent({
    method: "POST",
    path: "/api/health",
    headers: { authorization: "Bearer patient-token", "x-ispry-edge-secret": "edge-secret-value" },
    body: "{}",
  }), {}, { routes, env, skipSecrets: true });
  assert.equal(allowed.statusCode, 200);
  assert.equal(seen.headers.authorization, "Bearer patient-token");
  assert.equal(seen.headers["x-ispry-edge-secret"], undefined);

  const cron = await handler({ source: "aws.events", ispryPath: "/api/health" }, {}, { routes, env, skipSecrets: true });
  assert.equal(cron.statusCode, 200);
});

test("streamed writes arrive in order (Spry replies word by word)", async () => {
  const events = [];
  const routes = { spry: async () => ({ default(req, res) { res.setHeader("Content-Type", "text/plain"); res.write("Hel"); res.write("lo"); res.end(); } }) };
  await dispatch(requestFromEvent(urlEvent({ method: "POST", path: "/api/spry" })), {
    start(s, h) { events.push(["start", s, h["content-type"]]); },
    write(b) { events.push(["write", b.toString()]); },
    end() { events.push(["end"]); },
  }, { routes });
  assert.deepEqual(events, [["start", 200, "text/plain"], ["write", "Hel"], ["write", "lo"], ["end"]]);
});
