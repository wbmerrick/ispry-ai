import test from "node:test";
import assert from "node:assert/strict";
import { handleOps } from "./ops.js";
import {
  MEMBERSHIP_PRICE_ID_DEFAULT,
  PERMISSION_PROBES,
  checkStripeReadiness,
  judgePrice,
  keyMode,
  verdictFor,
} from "./_lib/stripe-readiness.js";

const KEY = "rk_live_" + "x".repeat(24);

function stripeFake({ deny = [], price = { unit_amount: 12500, recurring: { interval: "month" }, active: true }, visitPrice } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    calls.push({ url, method, body: init.body, auth: init.headers?.Authorization });
    const path = url.replace("https://api.stripe.com/v1", "");
    const probe = PERMISSION_PROBES.find((p) => p.path === path);
    if (probe && deny.includes(probe.name)) return { ok: false, status: 403, json: async () => ({}) };
    if (path.startsWith("/prices/")) {
      const body = path === `/prices/${MEMBERSHIP_PRICE_ID_DEFAULT}` ? price : visitPrice;
      if (!body) return { ok: false, status: 404, json: async () => ({}) };
      return { ok: true, status: 200, json: async () => body };
    }
    if (method === "GET") return { ok: true, status: 200, json: async () => ({ data: [] }) };
    return { ok: false, status: 404, json: async () => ({}) };
  };
  return { calls, fetchImpl };
}

test("verdicts: 403 is a missing permission, 400/404 mean the key reached the endpoint", () => {
  assert.equal(verdictFor(403), "missing");
  assert.equal(verdictFor(404), "ok");
  assert.equal(verdictFor(400), "ok");
  assert.equal(verdictFor(200), "ok");
  assert.equal(verdictFor(401), "invalid_key");
  assert.equal(verdictFor(500), "unknown");
  assert.equal(verdictFor(0), "unknown");
  assert.equal(keyMode("sk_test_abc"), "test");
  assert.equal(keyMode("rk_live_abc"), "live");
  assert.equal(keyMode(""), "missing");
});

test("write probes only touch made-up ids with an empty body, so nothing is created or charged", () => {
  for (const p of PERMISSION_PROBES) {
    if (p.method === "GET") continue;
    assert.match(p.path, /ispry_readiness_probe/, p.name);
  }
});

test("a fully permitted live key with the $125 monthly price is ready", async () => {
  const { calls, fetchImpl } = stripeFake();
  const out = await checkStripeReadiness({ env: { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: "whsec_x" }, fetchImpl });
  assert.equal(out.ready, true);
  assert.equal(out.key_mode, "live");
  assert.equal(out.key_kind, "restricted");
  assert.ok(out.permissions.every((p) => p.status === "ok"));
  assert.equal(out.membership_price.status, "ok");
  assert.equal(out.membership_price.amount_usd, 125);
  assert.equal(out.visit_price.status, "inline");
  assert.equal(out.visit_price.amount_usd, 75);
  for (const c of calls) {
    if (c.method === "POST") assert.equal(c.body, "");
  }
  assert.doesNotMatch(JSON.stringify(out), /rk_live_x/);
});

test("missing refund permission and the old $100 price are both reported", async () => {
  const { fetchImpl } = stripeFake({
    deny: ["refunds_write", "payment_intents_write"],
    price: { unit_amount: 10000, recurring: { interval: "month" }, active: true },
  });
  const out = await checkStripeReadiness({ env: { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: "whsec_x" }, fetchImpl });
  assert.equal(out.ready, false);
  const missing = out.permissions.filter((p) => p.status === "missing").map((p) => p.name).sort();
  assert.deepEqual(missing, ["payment_intents_write", "refunds_write"]);
  assert.equal(out.membership_price.status, "wrong_amount");
  assert.equal(out.membership_price.amount_usd, 100);
});

test("a visit price id is checked for $75 one-time", async () => {
  const { fetchImpl } = stripeFake({ visitPrice: { unit_amount: 4900, recurring: null, active: true } });
  const out = await checkStripeReadiness({
    env: { STRIPE_SECRET_KEY: KEY, STRIPE_WEBHOOK_SECRET: "whsec_x", STRIPE_VISIT_PRICE_ID: "price_visit123" },
    fetchImpl,
  });
  assert.equal(out.visit_price.status, "wrong_amount");
  assert.equal(out.visit_price.amount_usd, 49);
  assert.equal(out.ready, false);
});

test("a test key is never ready, and no key makes no Stripe call", async () => {
  const { fetchImpl } = stripeFake();
  const test1 = await checkStripeReadiness({ env: { STRIPE_SECRET_KEY: "sk_test_abc", STRIPE_WEBHOOK_SECRET: "whsec_x" }, fetchImpl });
  assert.equal(test1.ready, false);
  assert.equal(test1.key_mode, "test");
  let called = 0;
  const none = await checkStripeReadiness({ env: {}, fetchImpl: async () => { called += 1; return { ok: true, status: 200 }; } });
  assert.equal(called, 0);
  assert.equal(none.key_configured, false);
  assert.equal(none.ready, false);
});

test("price judgments cover inactive, missing, and no-permission", () => {
  assert.equal(judgePrice("price_a", { status: 404 }, { cents: 12500, recurring: "month" }).status, "not_found");
  assert.equal(judgePrice("price_a", { status: 403 }, { cents: 12500, recurring: "month" }).status, "no_permission");
  assert.equal(judgePrice("price_a", { status: 200, body: { unit_amount: 12500, recurring: { interval: "month" }, active: false } }, { cents: 12500, recurring: "month" }).status, "inactive");
  assert.equal(judgePrice("price_a", { status: 200, body: { unit_amount: 12500, recurring: { interval: "year" }, active: true } }, { cents: 12500, recurring: "month" }).status, "wrong_interval");
});

function callOps(deps, url) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    handleOps({ url, method: "GET", headers: { origin: "https://ispry.ai", authorization: `Bearer ${"a".repeat(30)}` } }, res, deps);
  });
}

test("/api/ops?check=stripe is physician-only and returns the probe", async () => {
  let probed = 0;
  const stripeCheck = async () => { probed += 1; return { ready: true }; };
  const patient = await callOps({
    sessionUser: async () => ({ id: "11111111-1111-4111-8111-111111111111", email: "patient@example.com", email_confirmed_at: "2026-01-01" }),
    env: { PHYSICIAN_EMAILS: "doc@example.com" },
    stripeCheck,
  }, "/api/ops?check=stripe");
  assert.equal(patient.status, 403);
  assert.equal(probed, 0);

  const signedOut = await callOps({ sessionUser: async () => null, stripeCheck }, "/api/ops?check=stripe");
  assert.equal(signedOut.status, 401);
  assert.equal(probed, 0);

  const doc = await callOps({
    sessionUser: async () => ({ id: "22222222-2222-4222-8222-222222222222", email: "doc@example.com", email_confirmed_at: "2026-01-01" }),
    env: { PHYSICIAN_EMAILS: "doc@example.com" },
    stripeCheck,
    load: async () => { throw new Error("metrics should not load"); },
  }, "/api/ops?check=stripe");
  assert.equal(doc.status, 200);
  assert.equal(doc.body.stripe.ready, true);
  assert.equal(probed, 1);
});
