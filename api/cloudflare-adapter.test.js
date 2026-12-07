import test from "node:test";
import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import worker from "../workers/index.js";
import {
  applyHeaders,
  cronPath,
  cronSchedules,
  headersFor,
  redirectFor,
  vercelConfig,
} from "../workers/vercel-config.js";
import { invokeNodeHandler, MAX_BODY } from "../workers/node-adapter.js";
import {
  apiRouteName,
  cronRequest,
  dispatchApi,
  handleFetch,
  handleScheduled,
  nodeRouteNames,
  webRouteNames,
} from "../workers/dispatch.js";

const root = path.join(import.meta.dirname, "..");

function parseJsonc(text) {
  return JSON.parse(text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, ""));
}

function assets(files) {
  return {
    async fetch(request) {
      const pathname = new URL(request.url).pathname;
      const hit = files[pathname];
      if (!hit) return new Response("missing", { status: 404, headers: { "content-type": "text/html; charset=utf-8" } });
      return new Response(hit.body, { status: hit.status || 200, headers: hit.headers || { "content-type": "text/html; charset=utf-8" } });
    },
  };
}

test("wrangler crons match vercel.json and the worker calls those paths", async () => {
  const wrangler = parseJsonc(await readFile(path.join(root, "wrangler.jsonc"), "utf8"));
  assert.deepEqual(wrangler.triggers.crons, cronSchedules());
  assert.deepEqual(cronSchedules(), vercelConfig.crons.map((item) => item.schedule));
  assert.equal(cronPath("*/15 * * * *"), "/api/stale-queue");
  assert.equal(cronPath("0 14 * * *"), "/api/refill-reminder");
  assert.equal(wrangler.main, "workers/index.js");
  assert.equal(wrangler.compatibility_date, "2026-12-07");
  assert.ok(wrangler.compatibility_flags.includes("nodejs_compat"));
  assert.equal(wrangler.assets.directory, "./public");
  assert.equal(wrangler.assets.html_handling, "none");
  assert.equal(wrangler.assets.not_found_handling, "404-page");
  assert.equal(wrangler.assets.run_worker_first, true);
  assert.equal(wrangler.assets.binding, "ASSETS");
  assert.equal(wrangler.vars, undefined);
  assert.equal(wrangler.observability.enabled, true);
  assert.equal(wrangler.observability.traces.enabled, true);
});

test("every api route file is registered and vercel.json is still the redirect source", async () => {
  const files = (await readdir(path.join(root, "api")))
    .filter((name) => name.endsWith(".js") && !name.endsWith(".test.js"))
    .map((name) => name.replace(/\.js$/, ""))
    .sort();
  assert.deepEqual([...nodeRouteNames, ...webRouteNames].sort(), files);
  assert.equal(vercelConfig.redirects.length > 40, true);
  assert.equal(redirectFor("/pricing.html"), null);
  assert.equal(apiRouteName("/api/health.js"), "");
  assert.equal(apiRouteName("/api/health"), "health");
  assert.equal(apiRouteName("/api/health/"), "health");
});

test("short paths redirect the way vercel.json does, and keep the query string", async () => {
  const named = {
    "/pricing": "/pricing.html",
    "/faq": "/faq.html",
    "/about": "/about.html",
    "/membership": "/pricing.html",
    "/weight-loss": "/weight-loss-tennessee.html",
    "/glp-1": "/weight-loss-tennessee.html",
  };
  for (const [source, destination] of Object.entries(named)) {
    const hit = redirectFor(source, "?from=ad");
    assert.equal(hit.status, 308, source);
    assert.equal(hit.location, `${destination}?from=ad`, source);
  }
  const env = { ASSETS: { async fetch() { throw new Error("should have redirected"); } } };
  for (const rule of vercelConfig.redirects) {
    const res = await handleFetch(new Request(`https://ispry.ai${rule.source}?x=1`), env);
    assert.equal(res.status, rule.permanent ? 308 : 307, rule.source);
    assert.equal(res.headers.get("location"), `${rule.destination}?x=1`, rule.source);
    assert.equal(res.headers.get("x-content-type-options"), "nosniff", rule.source);
  }
  const slash = await handleFetch(new Request("https://ispry.ai/pricing/"), env);
  assert.equal(slash.status, 308);
  assert.equal(slash.headers.get("location"), "/pricing.html");
});

test("security headers match vercel.json, with HSTS only off localhost", () => {
  const security = vercelConfig.headers.find((group) => group.source === "/(.*)");
  const onSite = headersFor("/index.html", { https: true });
  for (const header of security.headers) {
    const found = onSite.find(([key]) => key.toLowerCase() === header.key.toLowerCase());
    assert.equal(found?.[1], header.value, header.key);
  }
  const local = headersFor("/index.html", { https: false });
  assert.equal(local.some(([key]) => key.toLowerCase() === "strict-transport-security"), false);
  assert.equal(local.find(([key]) => key === "X-Frame-Options")[1], "DENY");
  const csp = onSite.find(([key]) => key === "Content-Security-Policy")[1];
  assert.match(csp, /https:\/\/challenges\.cloudflare\.com/);
  assert.equal(csp.includes("workers.dev"), false);
  const home = headersFor("/home.js", { https: true });
  const cache = vercelConfig.headers.find((group) => group.source === "/home.js").headers[0].value;
  assert.equal(home.find(([key]) => key === "Cache-Control")[1], cache);
  const media = headersFor("/media/intro.mp4", { https: true });
  assert.match(media.find(([key]) => key === "Cache-Control")[1], /immutable/);
  const missing = applyHeaders(new Response("no", { status: 404 }), "/nope", { https: true, notFound: true });
  assert.equal(missing.headers.get("x-robots-tag"), "noindex");
  const page = applyHeaders(new Response("no", { status: 200 }), "/404.html", { https: true });
  assert.equal(page.headers.get("x-robots-tag"), "noindex");
});

test("static files keep their body and gain the Vercel headers", async () => {
  const homeCache = vercelConfig.headers.find((group) => group.source === "/home.js").headers[0].value;
  const res = await handleFetch(new Request("https://ispry.ai/"), {
    ASSETS: assets({
      "/index.html": { body: "<!doctype html><title>iSpry</title> Spry" },
    }),
  });
  assert.equal(res.status, 200);
  assert.match(await res.text(), /Spry/);
  assert.equal(res.headers.get("x-frame-options"), "DENY");
  assert.match(res.headers.get("content-security-policy") || "", /script-src/);
  assert.match(res.headers.get("strict-transport-security") || "", /max-age=63072000/);

  const script = await handleFetch(new Request("https://ispry.ai/home.js"), {
    ASSETS: assets({ "/home.js": { body: "console.log(1)", headers: { "content-type": "text/javascript" } } }),
  });
  assert.equal(script.headers.get("cache-control"), homeCache);
  assert.equal(await script.text(), "console.log(1)");

  const missing = await handleFetch(new Request("https://ispry.ai/not-a-page"), {
    ASSETS: assets({}),
  });
  assert.equal(missing.status, 404);
  assert.equal(missing.headers.get("x-robots-tag"), "noindex");

  const local = await handleFetch(new Request("http://127.0.0.1:8787/"), {
    ASSETS: assets({ "/index.html": { body: "Spry" } }),
  });
  assert.equal(local.headers.get("strict-transport-security"), null);
  assert.equal(local.headers.get("x-content-type-options"), "nosniff");
});

test("GET /api/health and GET /api/checkout run the existing handlers", async () => {
  const health = await worker.fetch(new Request("http://127.0.0.1/api/health"), {});
  assert.equal(health.status, 200);
  const healthBody = await health.json();
  assert.equal(healthBody.status, "ok");
  assert.equal(typeof healthBody.cron_secret, "boolean");
  assert.equal(health.headers.get("cache-control"), "no-store");
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  assert.equal(health.headers.get("strict-transport-security"), null);
  assert.equal(JSON.stringify(healthBody).includes("secret_value"), false);

  const checkout = await worker.fetch(new Request("https://ispry.ai/api/checkout", {
    headers: { origin: "https://ispry.ai" },
  }), {});
  assert.equal(checkout.status, 200);
  const checkoutBody = await checkout.json();
  assert.equal(checkoutBody.processor, "stripe");
  assert.equal(checkoutBody.visit_price_usd, 75);
  assert.match(checkoutBody.signup_url, /^https:\/\/(buy|checkout|billing)\.stripe\.com\//);
  assert.match(checkout.headers.get("strict-transport-security") || "", /includeSubDomains/);

  const denied = await worker.fetch(new Request("https://ispry.ai/api/checkout", {
    headers: { origin: "https://evil.example" },
  }), {});
  assert.equal(denied.status, 403);

  const missing = await worker.fetch(new Request("https://ispry.ai/api/does-not-exist"), {});
  assert.equal(missing.status, 404);
});

test("the node adapter parses JSON, prefers Cloudflare's client IP, and streams", async () => {
  const echoed = await invokeNodeHandler((req, res) => {
    res.setHeader("content-type", "application/json");
    res.setHeader("Set-Cookie", "ispry_human=abc; HttpOnly; Path=/api/spry");
    res.end(JSON.stringify({
      ip: req.headers["x-real-ip"],
      proto: req.headers["x-forwarded-proto"],
      ping: req.body?.ping,
      check: req.query.check,
    }));
  }, new Request("https://ispry.ai/api/example?check=1", {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cf-connecting-ip": "203.0.113.9",
      "x-real-ip": "198.51.100.4",
      "x-forwarded-for": "198.51.100.4",
    },
    body: JSON.stringify({ ping: "ok" }),
  }));
  assert.equal(echoed.status, 200);
  assert.deepEqual(await echoed.json(), {
    ip: "203.0.113.9",
    proto: "https",
    ping: "ok",
    check: "1",
  });
  assert.match(echoed.headers.get("set-cookie") || "", /ispry_human=abc/);

  const streamed = await invokeNodeHandler((req, res) => {
    res.setHeader("content-type", "text/plain; charset=utf-8");
    res.write("Hello");
    res.write(" ");
    res.end("Spry");
  }, new Request("https://ispry.ai/api/spry"));
  assert.equal(await streamed.text(), "Hello Spry");

  const audio = await invokeNodeHandler((req, res) => {
    res.statusCode = 200;
    res.setHeader("content-type", "audio/mpeg");
    res.end(Buffer.from([1, 2, 3, 4]));
  }, new Request("https://ispry.ai/api/speak", { method: "POST" }));
  assert.deepEqual([...new Uint8Array(await audio.arrayBuffer())], [1, 2, 3, 4]);
  assert.equal(audio.headers.get("content-type"), "audio/mpeg");

  const huge = await invokeNodeHandler((req, res) => {
    res.end("no");
  }, new Request("https://ispry.ai/api/track", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "x".repeat(MAX_BODY + 1),
  }));
  assert.equal(huge.status, 413);
});

test("a handler exception does not copy the error text into the response", async () => {
  const res = await invokeNodeHandler(() => {
    throw new Error("patient jane@example.com said chest pain");
  }, new Request("https://ispry.ai/api/health"));
  assert.equal(res.status, 500);
  const text = await res.text();
  assert.equal(text.includes("jane"), false);
  assert.equal(text.includes("@"), false);
  assert.equal(text.includes("chest"), false);
  assert.deepEqual(JSON.parse(text), { error: "failed" });
});

test("Spry emergency and the config probe do not call the AI Gateway", async () => {
  const prev = process.env.AI_GATEWAY_API_KEY;
  const realFetch = globalThis.fetch;
  let calls = 0;
  process.env.AI_GATEWAY_API_KEY = "gateway-test-key";
  globalThis.fetch = async (...args) => {
    calls += 1;
    return realFetch(...args);
  };
  try {
    const probe = await handleFetch(new Request("https://ispry.ai/api/spry?check=1"), {
      AI_GATEWAY_API_KEY: "gateway-test-key",
    });
    assert.equal(probe.status, 200);
    const probeBody = await probe.json();
    assert.equal(probeBody.ok, true);
    assert.equal(probeBody.gateway_configured, true);
    assert.equal(probeBody.cloudflare_fallback_configured, false);
    assert.equal(JSON.stringify(probeBody).includes("gateway-test-key"), false);

    const emergency = await handleFetch(new Request("https://ispry.ai/api/spry", {
      method: "POST",
      headers: { origin: "https://ispry.ai", "content-type": "application/json" },
      body: JSON.stringify({ messages: [{ role: "user", content: "I think this is a heart attack" }] }),
    }), {});
    assert.equal(emergency.status, 200);
    const text = await emergency.text();
    assert.match(text, /\[EMERGENCY\]/);
    assert.match(text, /911/);
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
    if (prev === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = prev;
  }
});

test("cron requests carry the bearer secret and stay closed without it", async () => {
  const prev = {
    CRON_SECRET: process.env.CRON_SECRET,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_TO: process.env.NOTIFY_TO,
  };
  delete process.env.RESEND_API_KEY;
  delete process.env.NOTIFY_TO;
  delete process.env.CRON_SECRET;
  try {
    const built = cronRequest("*/15 * * * *", { CRON_SECRET: "cron-test-secret" });
    assert.equal(new URL(built.url).pathname, "/api/stale-queue");
    assert.equal(built.headers.get("authorization"), "Bearer cron-test-secret");
    await assert.rejects(() => handleScheduled({ cron: "*/15 * * * *" }, {}), /cron_failed/);
    await assert.rejects(() => handleScheduled({ cron: "not a schedule" }, { CRON_SECRET: "cron-test-secret" }), /cron_unmapped/);

    const stale = await handleScheduled({ cron: "*/15 * * * *" }, { CRON_SECRET: "cron-test-secret" });
    assert.equal(stale.status, 200);
    const staleBody = await stale.json();
    assert.equal(staleBody.ok, true);
    assert.equal(JSON.stringify(staleBody).includes("cron-test-secret"), false);

    const refill = await handleScheduled({ cron: "0 14 * * *" }, { CRON_SECRET: "cron-test-secret" });
    assert.equal(refill.status, 200);
    assert.equal((await refill.json()).sent, 0);

    const put = await dispatchApi(new Request("https://ispry.ai/api/stripe-webhook", { method: "PUT" }));
    assert.equal(put.status, 405);
    const akute = await dispatchApi(new Request("https://ispry.ai/api/akute-webhook"));
    assert.equal(akute.status, 200);
    assert.equal((await akute.json()).ok, true);
  } finally {
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
