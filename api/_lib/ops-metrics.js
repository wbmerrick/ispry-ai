// PHI-free practice counts for the physician. Inputs are timestamps and
// enums. The summary has counts, minute numbers, and YYYY-MM-DD keys.
// It never copies an email, a name, or free text.

import { supabaseConfig } from "../auth-config.js";
import { summarizeSources } from "./attribution.js";

const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
const STATUSES = new Set(["queued", "reviewed", "closed"]);
const DECISIONS = new Set(["ineligible", "accepted"]);
const CAPTURES = new Set(["authorized", "captured", "canceled", "expired"]);
const REFUND = new Set(["pending", "succeeded", "failed", "partial", "member_flagged", "needs_review"]);

export function windowDays(raw) {
  const n = Number(raw);
  if (n === 7 || n === 30 || n === 90) return n;
  return 30;
}

export function chicagoDay(iso) {
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const day = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(t));
  return DAY_RE.test(day) ? day : "";
}

/** Nearest-rank percentile. Empty input is null. Minutes are whole numbers. */
export function quantileMinutes(values, p) {
  const nums = (values || []).filter((n) => Number.isFinite(n) && n >= 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const rank = Math.ceil((p / 100) * nums.length);
  const index = Math.min(nums.length, Math.max(1, rank)) - 1;
  return Math.round(nums[index]);
}

function inWindow(iso, start, now) {
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= start && t <= now + 60_000;
}

/**
 * Aggregate already-narrow rows. Extra fields on a row are ignored.
 * `now` is epoch ms. `days` is 7, 30, or 90.
 */
export function summarizeOps({ queue = [], requests = [], usage = [], events = [], now = Date.now(), days = 30 } = {}) {
  const window = windowDays(days);
  const start = now - window * 24 * 60 * 60 * 1000;
  const startDay = chicagoDay(new Date(start).toISOString());
  const dayCounts = new Map();
  const durations = [];
  let queuedForReview = 0;

  for (const row of queue) {
    if (!row || !inWindow(row.submitted_at, start, now)) continue;
    if (!STATUSES.has(row.status)) continue;
    queuedForReview += 1;
    const day = chicagoDay(row.submitted_at);
    if (day) dayCounts.set(day, (dayCounts.get(day) || 0) + 1);
    const opened = Date.parse(row.submitted_at);
    const reviewed = Date.parse(row.reviewed_at);
    if (Number.isFinite(opened) && Number.isFinite(reviewed) && reviewed >= opened) {
      durations.push((reviewed - opened) / 60_000);
    }
  }

  let decided = 0;
  let ineligible = 0;
  let accepted = 0;
  let refunds = 0;
  let voids = 0;
  let expired = 0;
  for (const row of requests) {
    if (!row || !inWindow(row.created_at, start, now)) continue;
    if (DECISIONS.has(row.decision)) {
      decided += 1;
      if (row.decision === "ineligible") ineligible += 1;
      else accepted += 1;
    }
    if (row.refund_status === "succeeded") refunds += 1;
    if (row.capture_status === "canceled") voids += 1;
    if (row.capture_status === "expired") expired += 1;
  }

  let spryCalls = 0;
  let handoffs = 0;
  for (const row of usage) {
    if (!row || !DAY_RE.test(String(row.day || "")) || String(row.day) < startDay) continue;
    const n = Number(row.count);
    if (!Number.isInteger(n) || n < 0 || n > 100000) continue;
    if (row.endpoint === "spry") spryCalls += n;
    if (row.endpoint === "handoff") handoffs += n;
  }

  let staleAlerts = 0;
  let expiryAlerts = 0;
  for (const row of events) {
    if (!row || !inWindow(row.created_at, start, now)) continue;
    if (row.kind === "stale_alert") staleAlerts += 1;
    if (row.kind === "auth_expiry_alert") expiryAlerts += 1;
  }

  const requestsPerDay = [...dayCounts.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([day, count]) => ({ day, count }));

  return {
    window_days: window,
    requests_per_day: requestsPerDay,
    time_to_review: {
      sampled: durations.length,
      median_minutes: quantileMinutes(durations, 50),
      p90_minutes: quantileMinutes(durations, 90),
    },
    ineligible_rate: {
      decided,
      ineligible,
      accepted,
      rate: decided ? Math.round((ineligible / decided) * 10000) / 10000 : null,
    },
    refunds,
    voids,
    expired_authorizations: expired,
    funnel: {
      spry_calls: spryCalls,
      handoffs,
      queued_for_review: queuedForReview,
    },
    stale_alerts_sent: staleAlerts,
    auth_expiry_alerts_sent: expiryAlerts,
  };
}

/** Reject a summary that picked up an address or a sentence. Counts only. */
export function summaryIsPublic(summary) {
  const text = JSON.stringify(summary);
  if (/@/.test(text)) return false;
  if (/[A-Za-z0-9._%+-]+@/.test(text)) return false;
  if (/\b(symptom|diagnosis|semaglutide|uti|sore throat)\b/i.test(text)) return false;
  return true;
}

function serviceKey(env) {
  return String(env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

async function restGet(path, opts) {
  const env = opts.env || process.env;
  const key = serviceKey(env);
  if (!key) return { ok: false, reason: "not_configured", data: [] };
  const base = (env.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const r = await (opts.fetchImpl || fetch)(`${base}/rest/v1/${path}`, {
      headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" },
    });
    const data = await r.json().catch(() => []);
    if (!r.ok) return { ok: false, reason: `http_${r.status}`, data: [] };
    return { ok: true, data: Array.isArray(data) ? data : [] };
  } catch {
    return { ok: false, reason: "unreachable", data: [] };
  }
}

function sinceIso(now, days) {
  return new Date(now - days * 24 * 60 * 60 * 1000).toISOString();
}

export async function loadOpsSummary({ now = Date.now(), days = 30, env, fetchImpl } = {}) {
  const window = windowDays(days);
  const since = encodeURIComponent(sinceIso(now, window));
  const opts = { env, fetchImpl };
  const [queue, requests, usage, events, sources] = await Promise.all([
    restGet(
      `ispry_review_queue?submitted_at=gte.${since}&select=submitted_at,reviewed_at,status&order=submitted_at.asc&limit=1000`,
      opts,
    ),
    restGet(
      `ispry_requests?created_at=gte.${since}&select=created_at,decision,refund_status,capture_status&order=created_at.asc&limit=1000`,
      opts,
    ),
    restGet(
      `ispry_usage_daily?day=gte.${since.slice(0, 10)}&select=day,endpoint,count&limit=1000`,
      opts,
    ),
    restGet(
      `ispry_ops_events?created_at=gte.${since}&select=kind,created_at&order=created_at.asc&limit=1000`,
      opts,
    ),
    restGet(
      `ispry_source_daily?day=gte.${since.slice(0, 10)}&select=day,source,stage,count&limit=1000`,
      opts,
    ),
  ]);
  if (!queue.ok || !requests.ok) return { ok: false, reason: queue.reason || requests.reason || "store_error" };
  const summary = summarizeOps({
    queue: queue.data.filter((row) => STATUSES.has(row.status)).map((row) => ({
      submitted_at: row.submitted_at,
      reviewed_at: row.reviewed_at,
      status: row.status,
    })),
    requests: requests.data.map((row) => ({
      created_at: row.created_at,
      decision: DECISIONS.has(row.decision) ? row.decision : "",
      refund_status: REFUND.has(row.refund_status) ? row.refund_status : "",
      capture_status: CAPTURES.has(row.capture_status) ? row.capture_status : "",
    })),
    usage: usage.ok ? usage.data : [],
    events: events.ok ? events.data : [],
    now,
    days: window,
  });
  // Tracked-link counts. null when the table is not there yet (migration not applied).
  summary.sources = sources.ok ? summarizeSources(sources.data, since.slice(0, 10)) : null;
  if (!summaryIsPublic(summary)) return { ok: false, reason: "unsafe_summary" };
  summary.truncated = [queue, requests, usage, events].some((result) => result.ok && result.data.length >= 1000);
  if (!usage.ok) summary.funnel.spry_calls = null;
  if (!usage.ok) summary.funnel.handoffs = null;
  if (!events.ok) {
    summary.stale_alerts_sent = null;
    summary.auth_expiry_alerts_sent = null;
  }
  return { ok: true, summary };
}

export async function recordOpsEvent(kind, opts = {}) {
  if (kind !== "stale_alert" && kind !== "auth_expiry_alert") return { saved: false, reason: "bad_kind" };
  const env = opts.env || process.env;
  const key = serviceKey(env);
  if (!key) return { saved: false, reason: "not_configured" };
  const base = (env.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const r = await (opts.fetchImpl || fetch)(`${base}/rest/v1/ispry_ops_events`, {
      method: "POST",
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
        Prefer: "return=minimal",
      },
      body: JSON.stringify({ kind }),
    });
    if (!r.ok && r.status !== 409) return { saved: false, reason: `http_${r.status}` };
    return { saved: true };
  } catch {
    return { saved: false, reason: "unreachable" };
  }
}
