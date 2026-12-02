// One-time visit follow-up questions.
// The window is anchored on the paid visit (ispry_requests) and, when the
// physician has finished it, on that review time. No request text is stored
// here. The question itself is written only onto the Akute task.

import { supabaseConfig } from "../auth-config.js";
import { patientEmail } from "./care-status.js";
import { latestReviewedVisitAt } from "./review-queue.js";

export const DEFAULT_FOLLOWUP_DAYS = 7;
export const MAX_FOLLOWUP_DAYS = 90;
const DAY_MS = 24 * 60 * 60 * 1000;

export function followupDays(env = process.env) {
  const n = Number(env?.VISIT_FOLLOWUP_DAYS);
  if (!Number.isFinite(n)) return DEFAULT_FOLLOWUP_DAYS;
  const whole = Math.floor(n);
  if (whole < 1 || whole > MAX_FOLLOWUP_DAYS) return DEFAULT_FOLLOWUP_DAYS;
  return whole;
}

/**
 * Open from the visit anchor through `days` after it.
 * Anchor is the review time when that is later than payment, otherwise payment.
 * `now` equal to the end is closed.
 */
export function questionWindow({ paidAt, reviewedAt, now, days }) {
  const paid = Date.parse(paidAt || "");
  if (!Number.isFinite(paid)) return { open: false, until: null, reason: "no_visit" };
  const reviewed = Date.parse(reviewedAt || "");
  const anchor = Number.isFinite(reviewed) && reviewed > paid ? reviewed : paid;
  const span = (Number.isFinite(days) ? days : DEFAULT_FOLLOWUP_DAYS) * DAY_MS;
  const untilMs = anchor + span;
  const until = new Date(untilMs).toISOString();
  if (now < paid) return { open: false, until, reason: "not_yet" };
  if (now >= untilMs) return { open: false, until, reason: "closed" };
  return { open: true, until, reason: "open" };
}

/**
 * Member benefits use the member form. A one-time question is allowed only
 * for kind "question", inside the window, after Turnstile passes.
 * turnstile.ok false refuses. A skipped Turnstile check is ok: true.
 */
export function visitQuestionDecision({ benefits, kind, window, turnstile }) {
  if (benefits) return { allow: false, reason: "member_path" };
  if (kind !== "question") return { allow: false, code: "membership_inactive" };
  if (!window?.open) {
    const reason = window?.reason;
    const code = reason === "closed"
      ? "question_window_closed"
      : reason === "refunded"
        ? "visit_refunded"
        : reason === "ineligible"
          ? "visit_ineligible"
          : "membership_inactive";
    return { allow: false, code, until: window?.until || null };
  }
  if (turnstile && turnstile.ok === false) return { allow: false, code: "bot_check" };
  return { allow: true };
}

function serviceKey(env) {
  return String(env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

async function rest(path, opts = {}) {
  const env = opts.env || process.env;
  const key = serviceKey(env);
  if (!key) return { ok: false, reason: "not_configured", data: null };
  const base = (env.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const r = await (opts.fetchImpl || fetch)(`${base}/rest/v1/${path}`, {
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
      },
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, reason: `http_${r.status}`, data: null };
    return { ok: true, data };
  } catch {
    return { ok: false, reason: "unreachable", data: null };
  }
}

function visitRow(raw) {
  if (!raw || typeof raw !== "object") return null;
  const paid = Date.parse(raw.created_at || "");
  if (!Number.isFinite(paid)) return null;
  const capture = raw.capture_status;
  return {
    paidAt: new Date(paid).toISOString(),
    refunded: raw.refund_status === "succeeded",
    ineligible: raw.decision === "ineligible",
    // A manual-capture hold is not a collected visit. A missing status is a
    // legacy charge that was collected at checkout.
    unpaid: capture === "authorized" || capture === "canceled" || capture === "expired",
  };
}

async function listPaidVisits(email, opts) {
  const res = await rest(
    `ispry_requests?email=eq.${encodeURIComponent(email)}&plan=eq.visit&select=created_at,decision,refund_status,capture_status&order=created_at.desc&limit=8`,
    opts,
  );
  if (!res.ok) {
    const err = new Error(res.reason || "store");
    err.reason = res.reason;
    throw err;
  }
  const rows = Array.isArray(res.data) ? res.data : [];
  return rows.map(visitRow).filter(Boolean);
}

/** Latest qualifying one-time visit, plus the review time when it is later. */
export async function loadVisitQuestion(email, opts = {}) {
  const days = followupDays(opts.env || process.env);
  const now = opts.now || Date.now();
  const closed = { open: false, until: null, days, reason: "no_visit" };
  const mail = patientEmail(email);
  if (!mail) return closed;
  if (!serviceKey(opts.env || process.env)) return { ...closed, reason: "unavailable" };
  let visits;
  try {
    visits = await listPaidVisits(mail, opts);
  } catch {
    return { ...closed, reason: "unavailable" };
  }
  const qualifying = visits.find((v) => !v.refunded && !v.ineligible && !v.unpaid);
  if (!qualifying) {
    if (visits[0]?.refunded) return { ...closed, reason: "refunded" };
    if (visits[0]?.ineligible) return { ...closed, reason: "ineligible" };
    return closed;
  }
  let reviewedAt = "";
  try {
    reviewedAt = await latestReviewedVisitAt(mail, opts);
  } catch {
    reviewedAt = "";
  }
  const reviewedMs = Date.parse(reviewedAt || "");
  const paidMs = Date.parse(qualifying.paidAt);
  const attached = Number.isFinite(reviewedMs) && reviewedMs >= paidMs ? reviewedAt : "";
  const window = questionWindow({ paidAt: qualifying.paidAt, reviewedAt: attached, now, days });
  return { ...window, days };
}
