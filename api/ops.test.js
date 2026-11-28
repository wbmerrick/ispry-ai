import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { handleOps } from "./ops.js";
import { loadOpsSummary, quantileMinutes, summarizeOps, summaryIsPublic } from "./_lib/ops-metrics.js";

const ACTOR = "11111111-1111-4111-8111-111111111111";
const PHI = /patient@example\.com|sinus|uti|sore throat|semaglutide|@/;

function call(deps, url = "/api/ops?days=30") {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    handleOps({
      url,
      method: "GET",
      headers: { origin: "https://ispry.ai", authorization: `Bearer ${"a".repeat(30)}` },
    }, res, deps);
  });
}

test("median and p90 are counts, and emails on the input never leave the summary", () => {
  const now = Date.parse("2026-11-28T18:00:00.000Z");
  const summary = summarizeOps({
    now,
    days: 30,
    queue: [
      { status: "reviewed", submitted_at: "2026-11-20T12:00:00.000Z", reviewed_at: "2026-11-20T12:10:00.000Z", patient_email: "patient@example.com" },
      { status: "reviewed", submitted_at: "2026-11-21T12:00:00.000Z", reviewed_at: "2026-11-21T12:20:00.000Z" },
      { status: "reviewed", submitted_at: "2026-11-22T12:00:00.000Z", reviewed_at: "2026-11-22T12:30:00.000Z" },
      { status: "reviewed", submitted_at: "2026-11-23T12:00:00.000Z", reviewed_at: "2026-11-23T12:40:00.000Z" },
      { status: "reviewed", submitted_at: "2026-11-24T12:00:00.000Z", reviewed_at: "2026-11-24T13:40:00.000Z" },
      { status: "awaiting_payment", submitted_at: "2026-11-24T12:00:00.000Z", reviewed_at: null },
    ],
    requests: [
      { created_at: "2026-11-20T12:00:00.000Z", decision: "accepted", refund_status: "", capture_status: "captured", email: "patient@example.com" },
      { created_at: "2026-11-21T12:00:00.000Z", decision: "ineligible", refund_status: "succeeded", capture_status: "captured" },
      { created_at: "2026-11-22T12:00:00.000Z", decision: "ineligible", refund_status: "", capture_status: "canceled" },
      { created_at: "2026-11-23T12:00:00.000Z", decision: "", refund_status: "", capture_status: "expired" },
    ],
    usage: [
      { day: "2026-11-20", endpoint: "spry", count: 8 },
      { day: "2026-11-20", endpoint: "handoff", count: 2 },
    ],
    events: [
      { kind: "stale_alert", created_at: "2026-11-25T12:00:00.000Z" },
      { kind: "auth_expiry_alert", created_at: "2026-11-27T12:00:00.000Z" },
    ],
  });
  assert.deepEqual(quantileMinutes([10, 20, 30, 40, 100], 50), 30);
  assert.deepEqual(quantileMinutes([10, 20, 30, 40, 100], 90), 100);
  assert.equal(summary.time_to_review.sampled, 5);
  assert.equal(summary.time_to_review.median_minutes, 30);
  assert.equal(summary.time_to_review.p90_minutes, 100);
  assert.equal(summary.ineligible_rate.ineligible, 2);
  assert.equal(summary.ineligible_rate.decided, 3);
  assert.equal(summary.refunds, 1);
  assert.equal(summary.voids, 1);
  assert.equal(summary.expired_authorizations, 1);
  assert.equal(summary.funnel.spry_calls, 8);
  assert.equal(summary.funnel.handoffs, 2);
  assert.equal(summary.funnel.queued_for_review, 5);
  assert.equal(summary.stale_alerts_sent, 1);
  assert.equal(summary.auth_expiry_alerts_sent, 1);
  assert.equal(summary.requests_per_day.length, 5);
  assert.equal(summaryIsPublic(summary), true);
  assert.doesNotMatch(JSON.stringify(summary), PHI);
});

test("ops metrics require the physician session and return counts only", async () => {
  let loaded = 0;
  const signedOut = await call({ sessionUser: async () => null, load: async () => { loaded += 1; return { ok: true, summary: {} }; } });
  assert.equal(signedOut.status, 401);
  assert.equal(loaded, 0);

  const patient = await call({
    env: { PHYSICIAN_EMAILS: "physician@example.com" },
    sessionUser: async () => ({ id: ACTOR, email: "patient@example.com", role: "" }),
    load: async () => { loaded += 1; return { ok: true, summary: { refunds: 1 } }; },
  });
  assert.equal(patient.status, 403);
  assert.equal(patient.body.error, "forbidden");
  assert.equal(loaded, 0);

  const summary = summarizeOps({
    now: Date.parse("2026-11-28T18:00:00.000Z"),
    days: 7,
    queue: [{ status: "queued", submitted_at: "2026-11-28T12:00:00.000Z" }],
    requests: [],
    usage: [],
    events: [],
  });
  const physician = await call({
    env: { PHYSICIAN_EMAILS: "physician@example.com" },
    sessionUser: async () => ({ id: ACTOR, email: "physician@example.com", role: "physician" }),
    load: async () => { loaded += 1; return { ok: true, summary }; },
  }, "/api/ops?days=7");
  assert.equal(physician.status, 200);
  assert.equal(physician.body.ok, true);
  assert.equal(physician.body.funnel.queued_for_review, 1);
  assert.equal(loaded, 1);
  assert.doesNotMatch(JSON.stringify(physician.body), PHI);

  const leaked = await call({
    env: { PHYSICIAN_EMAILS: "physician@example.com" },
    sessionUser: async () => ({ id: ACTOR, email: "physician@example.com", role: "physician" }),
    load: async () => ({ ok: true, summary: { note: "patient@example.com" } }),
  });
  assert.equal(leaked.status, 503);
  assert.equal(leaked.body.error, "store_unavailable");
  assert.doesNotMatch(JSON.stringify(leaked.body), /patient@example\.com/);
});

test("a full usage or alert query marks the summary truncated", async () => {
  const usage = Array.from({ length: 1000 }, () => ({ day: "2026-11-20", endpoint: "spry", count: 1 }));
  const loaded = await loadOpsSummary({
    now: Date.parse("2026-11-28T18:00:00.000Z"),
    days: 30,
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_URL: "https://example.supabase.co" },
    fetchImpl: async (url) => {
      const path = String(url);
      if (path.includes("ispry_usage_daily")) return new Response(JSON.stringify(usage), { status: 200 });
      return new Response("[]", { status: 200, headers: { "Content-Type": "application/json" } });
    },
  });
  assert.equal(loaded.ok, true);
  assert.equal(loaded.summary.truncated, true);
  assert.equal(loaded.summary.funnel.queued_for_review, 0);
  assert.doesNotMatch(JSON.stringify(loaded.summary), PHI);
});

test("the metrics page is not indexed and does not render an account email", async () => {
  const root = path.join(import.meta.dirname, "..");
  const html = await readFile(path.join(root, "public/ops.html"), "utf8");
  const js = await readFile(path.join(root, "public/ops.js"), "utf8");
  assert.match(html, /noindex/);
  assert.match(html, /Counts only/);
  assert.doesNotMatch(js, /session\.user\.email|textContent = .*email/);
  const robots = await readFile(path.join(root, "public/robots.txt"), "utf8");
  assert.match(robots, /Disallow:\s*\/ops\.html/);
});
