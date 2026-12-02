// PHI-free check-in reminders.
// A due date is a calendar day with no drug name. It is set from an Akute
// medication webhook's days_supply when that value is a plain integer, or
// from a completed refill task plus REFILL_INTERVAL_DAYS. The email is a
// fixed sentence, a sign-in link, and an opt-out link. Patients are opted
// out until they opt in. The opt-out token is not an email address.

import { randomBytes } from "node:crypto";
import { supabaseConfig } from "../auth-config.js";
import { patientEmail, safeAkuteId, statusMailIsSafe } from "./care-status.js";

export const DEFAULT_REFILL_INTERVAL_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const TOKEN_RE = /^[a-f0-9]{64}$/;
const OPT_OUT_URL = /^https:\/\/ispry\.ai\/api\/refill-opt-out\?token=[a-f0-9]{64}$/;
const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function refillIntervalDays(env = process.env) {
  const n = Number(env?.REFILL_INTERVAL_DAYS);
  if (!Number.isFinite(n)) return DEFAULT_REFILL_INTERVAL_DAYS;
  const whole = Math.floor(n);
  if (whole < 7 || whole > 180) return DEFAULT_REFILL_INTERVAL_DAYS;
  return whole;
}

export function newOptOutToken() {
  return randomBytes(32).toString("hex");
}

/** Calendar day in America/Chicago, YYYY-MM-DD. */
export function chicagoDate(now) {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(new Date(now));
  const get = (type) => parts.find((p) => p.type === type)?.value || "";
  const iso = `${get("year")}-${get("month")}-${get("day")}`;
  return DATE_RE.test(iso) ? iso : "";
}

export function shiftDate(iso, days) {
  const t = Date.parse(`${iso}T00:00:00Z`);
  if (!Number.isFinite(t)) return "";
  return new Date(t + days * DAY_MS).toISOString().slice(0, 10);
}

/** Due the Chicago calendar day of the anchor plus days_supply. No drug is read. */
export function dueOnFromSupply({ anchorDate, daysSupply, eventMs }) {
  const n = Number(daysSupply);
  if (!Number.isInteger(n) || n < 1 || n > 365) return "";
  let start = DATE_RE.test(String(anchorDate || "")) ? Date.parse(`${anchorDate}T00:00:00Z`) : NaN;
  if (!Number.isFinite(start) && Number.isFinite(eventMs)) {
    const day = new Date(eventMs).toISOString().slice(0, 10);
    start = Date.parse(`${day}T00:00:00Z`);
  }
  if (!Number.isFinite(start)) return "";
  return new Date(start + n * DAY_MS).toISOString().slice(0, 10);
}

export function dueOnFromTask(reviewedAt, intervalDays) {
  const t = Date.parse(reviewedAt || "");
  const n = Number(intervalDays);
  if (!Number.isFinite(t) || !Number.isInteger(n) || n < 1) return "";
  return new Date(t + n * DAY_MS).toISOString().slice(0, 10);
}

/** Today or yesterday only, so the first deploy does not mail a backlog. */
export function reminderIsDue(dueOn, today) {
  if (!DATE_RE.test(String(dueOn || "")) || !DATE_RE.test(String(today || ""))) return false;
  const yesterday = shiftDate(today, -1);
  return dueOn === today || dueOn === yesterday;
}

/**
 * Fixed check-in copy. The only variable is the opt-out URL, and it must be
 * the iSpry link with a 64-hex token. Anything else refuses to build a message.
 */
export function refillReminderCopy(optOutUrl) {
  const url = String(optOutUrl || "");
  if (!OPT_OUT_URL.test(url)) return null;
  const copy = {
    subject: "iSpry: time to check in about your ongoing care",
    text: [
      "It's time to check in about your ongoing care.",
      "Sign in to My care to send a request to your physician: https://ispry.ai/member.html",
      `To stop these emails, open this link: ${url}`,
      "This email does not include a medication name, a symptom, or a diagnosis.",
      "iSpry is not for emergencies. Call 911, or call or text 988 if you are in crisis.",
      "Questions: call or text (731) 415-0724.",
    ].join("\n\n"),
  };
  return statusMailIsSafe(copy) ? copy : null;
}

export function optOutUrl(token) {
  const t = String(token || "");
  if (!TOKEN_RE.test(t)) return "";
  return `https://ispry.ai/api/refill-opt-out?token=${t}`;
}

/**
 * One email per opted-in address. Extra fields on a row are ignored.
 * A failed send releases the claim so a later run can try again.
 */
export async function runRefillReminders({ due, prefs, today, claim, send, release }) {
  const byEmail = new Map();
  for (const pref of prefs || []) {
    const email = patientEmail(pref?.patient_email);
    const url = optOutUrl(pref?.opt_out_token);
    if (!email || pref?.refill_opt_in !== true || !url) continue;
    byEmail.set(email, { url, rows: [] });
  }
  for (const row of due || []) {
    const email = patientEmail(row?.patient_email);
    const slot = email ? byEmail.get(email) : null;
    if (!slot || row?.reminded_at || !reminderIsDue(row?.due_on, today)) continue;
    slot.rows.push(row);
  }
  let sent = 0;
  let failed = 0;
  for (const [email, slot] of byEmail) {
    if (!slot.rows.length) continue;
    const copy = refillReminderCopy(slot.url);
    if (!copy) {
      failed += 1;
      continue;
    }
    const claimed = [];
    for (const row of slot.rows) {
      if (await claim(row)) claimed.push(row);
    }
    if (!claimed.length) continue;
    let result;
    try {
      result = await send(email, copy);
    } catch {
      result = { sent: false };
    }
    if (!result?.sent) {
      failed += 1;
      if (release) await release(claimed);
      continue;
    }
    sent += 1;
  }
  return { sent, failed };
}

function serviceKey(env) {
  return String(env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

async function rest(path, { method = "GET", body, prefer, env, fetchImpl } = {}) {
  const key = serviceKey(env || process.env);
  if (!key) return { ok: false, status: 0, reason: "not_configured", data: null };
  const base = (env?.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const r = await (fetchImpl || fetch)(`${base}/rest/v1/${path}`, {
      method,
      headers: {
        apikey: key,
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        "Content-Type": "application/json",
        ...(prefer ? { Prefer: prefer } : {}),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (!r.ok && r.status !== 409) return { ok: false, status: r.status, reason: `http_${r.status}`, data };
    return { ok: r.ok, status: r.status, data };
  } catch {
    return { ok: false, status: 0, reason: "unreachable", data: null };
  }
}

function first(data) {
  if (Array.isArray(data)) return data[0] || null;
  if (data && typeof data === "object") return data;
  return null;
}

const TASK_KINDS = new Set(["refill", "followup", "question", "visit_question"]);

export async function rememberTaskKind({ email, taskId, kind } = {}, opts = {}) {
  const mail = patientEmail(email);
  const id = safeAkuteId(taskId);
  if (!mail || !id || !TASK_KINDS.has(kind)) return { saved: false, reason: "bad_row" };
  const res = await rest("ispry_task_meta", {
    method: "POST",
    body: { akute_task_id: id, patient_email: mail, request_kind: kind },
    prefer: "return=minimal",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (res.status === 409) return { saved: true, duplicate: true };
  if (!res.ok) return { saved: false, reason: res.reason || "store" };
  return { saved: true };
}

export async function taskKind(taskId, opts = {}) {
  const id = safeAkuteId(taskId);
  if (!id) return "";
  const res = await rest(
    `ispry_task_meta?akute_task_id=eq.${encodeURIComponent(id)}&select=request_kind&limit=1`,
    opts,
  );
  const kind = first(res.data)?.request_kind;
  return TASK_KINDS.has(kind) ? kind : "";
}

async function findDueByKey(externalKey, opts) {
  const res = await rest(
    `ispry_refill_due?external_key=eq.${encodeURIComponent(externalKey)}&select=id,due_on,reminded_at&limit=1`,
    opts,
  );
  const row = first(res.data);
  if (!row?.id) return null;
  return { id: String(row.id), due_on: String(row.due_on || "").slice(0, 10), reminded_at: row.reminded_at || null };
}

async function insertDue(row, opts) {
  const res = await rest("ispry_refill_due", {
    method: "POST",
    body: row,
    prefer: "return=minimal",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (res.status === 409) return { saved: true, duplicate: true };
  if (!res.ok) return { saved: false, reason: res.reason || "store" };
  return { saved: true };
}

export async function scheduleDaysSupply(input = {}, opts = {}) {
  const email = patientEmail(input.email);
  const medId = safeAkuteId(input.medId);
  const due = dueOnFromSupply({
    anchorDate: input.anchor,
    daysSupply: input.daysSupply,
    eventMs: Number.isFinite(input.at) ? input.at : Date.parse(input.at || ""),
  });
  if (!email || !medId || !due) return { saved: false, reason: "bad_row" };
  const key = `med:${medId}`;
  const existing = await findDueByKey(key, opts);
  const patientId = safeAkuteId(input.patientId) || null;
  let saved;
  if (existing?.due_on === due) saved = { saved: true, duplicate: true };
  else if (existing?.id) {
    const res = await rest(`ispry_refill_due?id=eq.${existing.id}`, {
      method: "PATCH",
      body: { due_on: due, reminded_at: null, akute_patient_id: patientId },
      prefer: "return=minimal",
      env: opts.env,
      fetchImpl: opts.fetchImpl,
    });
    saved = res.ok ? { saved: true, updated: true } : { saved: false, reason: res.reason || "store" };
  } else {
    saved = await insertDue({
      patient_email: email,
      due_on: due,
      source: "days_supply",
      external_key: key,
      akute_patient_id: patientId,
    }, opts);
  }
  if (saved.saved) await deferTaskReminders(email, due, opts);
  return saved;
}

/** An unsent refill-task date that is earlier than days-supply waits for that date. */
async function deferTaskReminders(email, supplyDue, opts) {
  if (!DATE_RE.test(String(supplyDue || ""))) return;
  await rest(
    `ispry_refill_due?patient_email=eq.${encodeURIComponent(email)}&source=eq.task_completed&reminded_at=is.null&due_on=lt.${supplyDue}`,
    {
      method: "PATCH",
      body: { due_on: supplyDue },
      prefer: "return=minimal",
      env: opts.env,
      fetchImpl: opts.fetchImpl,
    },
  );
}

export async function scheduleRefillFromTask(input = {}, opts = {}) {
  const email = patientEmail(input.email);
  const taskId = safeAkuteId(input.taskId);
  if (!email || !taskId) return { saved: false, reason: "bad_row" };
  const kind = await taskKind(taskId, opts);
  if (kind !== "refill") return { saved: false, skipped: true };
  const supply = await rest(
    `ispry_refill_due?patient_email=eq.${encodeURIComponent(email)}&source=eq.days_supply&select=id&limit=1`,
    opts,
  );
  if (first(supply.data)?.id) return { saved: false, skipped: true, reason: "has_supply" };
  const due = dueOnFromTask(input.reviewedAt, refillIntervalDays(opts.env || process.env));
  if (!due) return { saved: false, reason: "bad_date" };
  const existing = await findDueByKey(`task:${taskId}`, opts);
  if (existing) return { saved: true, duplicate: true };
  return insertDue({
    patient_email: email,
    due_on: due,
    source: "task_completed",
    external_key: `task:${taskId}`,
    akute_patient_id: safeAkuteId(input.patientId) || null,
  }, opts);
}

export async function refillPrefFor(email, opts = {}) {
  const mail = patientEmail(email);
  if (!mail || !serviceKey(opts.env || process.env)) return { opted_in: false };
  const res = await rest(
    `ispry_care_prefs?patient_email=eq.${encodeURIComponent(mail)}&select=refill_opt_in&limit=1`,
    opts,
  );
  if (!res.ok) return { opted_in: false };
  return { opted_in: first(res.data)?.refill_opt_in === true };
}

export async function setRefillOptIn(email, optedIn, opts = {}) {
  const mail = patientEmail(email);
  if (!mail) return { ok: false, reason: "bad_email" };
  const env = opts.env || process.env;
  if (!serviceKey(env)) return { ok: false, reason: "not_configured" };
  const current = await rest(
    `ispry_care_prefs?patient_email=eq.${encodeURIComponent(mail)}&select=opt_out_token&limit=1`,
    { ...opts, env },
  );
  if (!current.ok && current.reason !== "not_configured") {
    if (current.status === 0 || (current.status && current.status >= 500)) {
      return { ok: false, reason: current.reason || "store" };
    }
  }
  if (current.reason === "not_configured") return { ok: false, reason: "not_configured" };
  const on = optedIn === true;
  let token = String(first(current.data)?.opt_out_token || "");
  if (!TOKEN_RE.test(token)) token = on ? newOptOutToken() : "";
  const body = {
    patient_email: mail,
    refill_opt_in: on,
    updated_at: new Date(opts.now || Date.now()).toISOString(),
  };
  if (TOKEN_RE.test(token)) body.opt_out_token = token;
  const res = await rest("ispry_care_prefs?on_conflict=patient_email", {
    method: "POST",
    body,
    prefer: "resolution=merge-duplicates,return=minimal",
    env,
    fetchImpl: opts.fetchImpl,
  });
  if (!res.ok && res.status !== 409) return { ok: false, reason: res.reason || "store" };
  return { ok: true, opted_in: on };
}

export async function optOutByToken(token, opts = {}) {
  const t = String(token || "");
  if (!TOKEN_RE.test(t)) return { ok: false, reason: "bad_token" };
  const found = await rest(
    `ispry_care_prefs?opt_out_token=eq.${t}&select=patient_email&limit=1`,
    opts,
  );
  const email = patientEmail(first(found.data)?.patient_email);
  if (!found.ok || !email) return { ok: false, reason: found.reason === "not_configured" ? "not_configured" : "unknown" };
  const res = await rest(`ispry_care_prefs?patient_email=eq.${encodeURIComponent(email)}`, {
    method: "PATCH",
    body: { refill_opt_in: false, updated_at: new Date(opts.now || Date.now()).toISOString() },
    prefer: "return=minimal",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (!res.ok) return { ok: false, reason: res.reason || "store" };
  return { ok: true };
}

export async function listReminderWork(today, opts = {}) {
  const yesterday = shiftDate(today, -1);
  if (!yesterday) return { due: [], prefs: [] };
  const dueRes = await rest(
    `ispry_refill_due?reminded_at=is.null&due_on=gte.${yesterday}&due_on=lte.${today}&select=id,patient_email,due_on,source&limit=100`,
    opts,
  );
  if (!dueRes.ok) {
    const err = new Error(dueRes.reason || "store");
    err.reason = dueRes.reason;
    throw err;
  }
  const prefRes = await rest(
    `ispry_care_prefs?refill_opt_in=eq.true&select=patient_email,refill_opt_in,opt_out_token&limit=200`,
    opts,
  );
  if (!prefRes.ok) {
    const err = new Error(prefRes.reason || "store");
    err.reason = prefRes.reason;
    throw err;
  }
  const due = (Array.isArray(dueRes.data) ? dueRes.data : []).map((row) => ({
    id: String(row.id || ""),
    patient_email: patientEmail(row.patient_email),
    due_on: String(row.due_on || "").slice(0, 10),
    source: row.source === "days_supply" || row.source === "task_completed" ? row.source : "",
  })).filter((row) => row.id && row.patient_email);
  const prefs = (Array.isArray(prefRes.data) ? prefRes.data : []).map((row) => ({
    patient_email: patientEmail(row.patient_email),
    refill_opt_in: row.refill_opt_in === true,
    opt_out_token: TOKEN_RE.test(String(row.opt_out_token || "")) ? String(row.opt_out_token) : "",
  })).filter((row) => row.patient_email);
  return { due, prefs };
}

export async function claimReminder(row, now, opts = {}) {
  const id = String(row?.id || "");
  if (!/^[0-9a-f-]{36}$/i.test(id)) return false;
  const res = await rest(`ispry_refill_due?id=eq.${id}&reminded_at=is.null`, {
    method: "PATCH",
    body: { reminded_at: new Date(now).toISOString() },
    prefer: "return=representation",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  const saved = first(res.data);
  return Boolean(saved?.id);
}

export async function releaseReminders(rows, opts = {}) {
  for (const row of rows || []) {
    const id = String(row?.id || "");
    if (!/^[0-9a-f-]{36}$/i.test(id)) continue;
    await rest(`ispry_refill_due?id=eq.${id}`, {
      method: "PATCH",
      body: { reminded_at: null },
      prefer: "return=minimal",
      env: opts.env,
      fetchImpl: opts.fetchImpl,
    });
  }
}

async function sendRefillMail(to, copy) {
  const key = String(process.env.RESEND_API_KEY || "").trim();
  if (!key) return { sent: false, reason: "not_configured" };
  const from = process.env.NOTIFY_FROM || "iSpry <onboarding@resend.dev>";
  try {
    const r = await fetch("https://api.resend.com/emails", {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        from,
        to: [to],
        subject: copy.subject.slice(0, 200),
        text: copy.text.slice(0, 4000),
      }),
    });
    if (r.status === 409) return { sent: true, duplicate: true };
    if (!r.ok) return { sent: false, reason: `http_${r.status}` };
    return { sent: true };
  } catch {
    return { sent: false, reason: "error" };
  }
}

export async function sweepRefillReminders(opts = {}) {
  const now = opts.now || Date.now();
  const today = chicagoDate(now);
  if (!today) return { sent: 0, failed: 0, reason: "bad_date" };
  const env = opts.env || process.env;
  if (!String(env.RESEND_API_KEY || process.env.RESEND_API_KEY || "").trim() && opts.send === undefined) {
    return { sent: 0, failed: 0, reason: "not_configured" };
  }
  const storeOpts = { env, fetchImpl: opts.fetchImpl };
  const work = await (opts.load || listReminderWork)(today, storeOpts);
  return runRefillReminders({
    due: work.due,
    prefs: work.prefs,
    today,
    claim: opts.claim || ((row) => claimReminder(row, now, storeOpts)),
    send: opts.send || sendRefillMail,
    release: opts.release || ((rows) => releaseReminders(rows, storeOpts)),
  });
}
