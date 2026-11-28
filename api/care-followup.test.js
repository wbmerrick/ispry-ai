import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import handler from "./member.js";
import { GET as refillCron } from "./refill-reminder.js";
import { handleOptOut } from "./refill-opt-out.js";
import { handleReceipt } from "./receipt.js";
import { applyAkuteEvent, noteIntakeFiled } from "./_lib/care-flow.js";
import {
  medicationSupply,
  planAkuteEvent,
  sendsVisitSummary,
  statusCopy,
  statusMailIsSafe,
} from "./_lib/care-status.js";
import {
  chargeOwnedBy,
  itemsFromStripe,
  practiceIds,
  receiptDocument,
} from "./_lib/receipt.js";
import {
  chicagoDate,
  dueOnFromSupply,
  optOutByToken,
  refillIntervalDays,
  refillReminderCopy,
  reminderIsDue,
  runRefillReminders,
  scheduleDaysSupply,
  shiftDate,
} from "./_lib/refill-reminder.js";
import {
  followupDays,
  loadVisitQuestion,
  questionWindow,
  visitQuestionDecision,
} from "./_lib/visit-question.js";

const DAY = 24 * 60 * 60 * 1000;
const POISON = ["semaglutide", "lisinopril", "sore throat", "UTI", "tablet", "Jane Doe"];
const TOKEN = "ab".repeat(32);

function jsonResponse(data, status = 200) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function callMember(req = {}) {
  const headers = { origin: "https://ispry.ai", ...(req.headers || {}) };
  const { headers: _ignored, ...rest } = req;
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body), headers: this.headers }); },
    };
    handler({ url: "/api/member", ...rest, headers }, res);
  });
}

test("the follow-up window is 7 days and closes on the exact boundary", () => {
  assert.equal(followupDays({}), 7);
  assert.equal(followupDays({ VISIT_FOLLOWUP_DAYS: "0" }), 7);
  assert.equal(followupDays({ VISIT_FOLLOWUP_DAYS: "nope" }), 7);
  assert.equal(followupDays({ VISIT_FOLLOWUP_DAYS: "400" }), 7);
  assert.equal(followupDays({ VISIT_FOLLOWUP_DAYS: "14" }), 14);
  const paid = "2026-11-01T15:00:00.000Z";
  const paidMs = Date.parse(paid);
  assert.equal(questionWindow({ paidAt: paid, now: paidMs + 7 * DAY - 1, days: 7 }).open, true);
  const closed = questionWindow({ paidAt: paid, now: paidMs + 7 * DAY, days: 7 });
  assert.equal(closed.open, false);
  assert.equal(closed.reason, "closed");
  const reviewed = new Date(paidMs + 8 * DAY).toISOString();
  const later = questionWindow({ paidAt: paid, reviewedAt: reviewed, now: paidMs + 10 * DAY, days: 7 });
  assert.equal(later.open, true);
  assert.equal(questionWindow({ paidAt: "", now: paidMs, days: 7 }).reason, "no_visit");
});

test("a one-time question is allowed only inside the window and after Turnstile", () => {
  const open = { open: true, until: "2026-11-08T00:00:00.000Z", reason: "open" };
  assert.equal(visitQuestionDecision({ benefits: true, kind: "question", window: open, turnstile: { ok: true } }).reason, "member_path");
  assert.equal(visitQuestionDecision({ benefits: false, kind: "refill", window: open, turnstile: { ok: true } }).code, "membership_inactive");
  assert.equal(visitQuestionDecision({ benefits: false, kind: "question", window: { open: false, reason: "closed", until: "x" }, turnstile: { ok: true } }).code, "question_window_closed");
  assert.equal(visitQuestionDecision({ benefits: false, kind: "question", window: open, turnstile: { ok: false } }).code, "bot_check");
  assert.equal(visitQuestionDecision({ benefits: false, kind: "question", window: open, turnstile: { ok: true } }).allow, true);
});

test("a refunded visit does not open a follow-up question", async () => {
  const real = globalThis.fetch;
  const prev = process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("ispry_requests")) {
      return jsonResponse([{ created_at: new Date().toISOString(), decision: null, refund_status: "succeeded" }]);
    }
    return jsonResponse([]);
  };
  try {
    const window = await loadVisitQuestion("patient@example.com", { now: Date.now() });
    assert.equal(window.open, false);
    assert.equal(window.reason, "refunded");
    globalThis.fetch = async (url) => {
      if (String(url).includes("ispry_requests")) {
        return jsonResponse([{
          created_at: new Date().toISOString(),
          decision: null,
          refund_status: null,
          capture_status: "authorized",
        }]);
      }
      return jsonResponse([]);
    };
    const held = await loadVisitQuestion("patient@example.com", { now: Date.now() });
    assert.equal(held.open, false);
    assert.equal(held.reason, "no_visit");
  } finally {
    globalThis.fetch = real;
    if (prev === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prev;
  }
});

test("check-in email is fixed, has an opt-out link, and drops clinical text", async () => {
  assert.equal(refillReminderCopy("https://evil.example/opt-out?token=" + TOKEN), null);
  assert.equal(refillReminderCopy("https://ispry.ai/api/refill-opt-out?token=" + TOKEN + "&drug=semaglutide"), null);
  assert.equal(refillReminderCopy("https://ispry.ai/member.html"), null);
  const copy = refillReminderCopy("https://ispry.ai/api/refill-opt-out?token=" + TOKEN);
  assert.equal(statusMailIsSafe(copy), true);
  assert.match(copy.subject, /time to check in about your ongoing care/);
  assert.match(copy.text, /https:\/\/ispry\.ai\/member\.html/);
  assert.match(copy.text, new RegExp("token=" + TOKEN));
  for (const word of POISON) assert.equal(`${copy.subject}\n${copy.text}`.includes(word), false, word);
  assert.equal(refillIntervalDays({}), 30);
  assert.equal(refillIntervalDays({ REFILL_INTERVAL_DAYS: "3" }), 30);
  assert.equal(dueOnFromSupply({ anchorDate: "2026-11-01", daysSupply: 30 }), "2026-12-01");
  assert.equal(dueOnFromSupply({ anchorDate: "semaglutide", daysSupply: "tablet" }), "");
  assert.equal(dueOnFromSupply({ daysSupply: 30, eventMs: Date.parse("2026-11-01T12:00:00.000Z") }), "2026-12-01");
  const supply = medicationSupply({ name: "semaglutide", sig: "one tablet", days_supply: "30", written_date: "2026-11-01" });
  assert.deepEqual(supply, { daysSupply: 30, anchor: "2026-11-01" });
  assert.equal(JSON.stringify(supply).includes("semaglutide"), false);
  assert.equal(JSON.stringify(medicationSupply({ days_supply: "semaglutide" })).includes("semaglutide"), false);
  const planned = planAkuteEvent({
    resource_type: "Medications",
    event_type: "update",
    patient_id: "pat_1",
    data: { id: "med_abc123", status: "sent", name: "semaglutide", sig: "one tablet", days_supply: 30, written_date: "2026-11-01" },
  });
  assert.equal(planned.daysSupply, 30);
  assert.equal(planned.anchor, "2026-11-01");
  for (const word of POISON) assert.equal(JSON.stringify(planned).includes(word), false, word);
  assert.equal(sendsVisitSummary("stripe_visit"), true);
  assert.equal(sendsVisitSummary("intake"), true);
  assert.equal(sendsVisitSummary("member_request"), false);
  assert.equal(statusMailIsSafe(statusCopy("summary")), true);
});

test("reminders go only to opted-in patients, and a failed send is released", async () => {
  const today = "2026-11-28";
  assert.equal(chicagoDate(Date.parse("2026-11-28T06:30:00.000Z")), "2026-11-28");
  assert.equal(chicagoDate(Date.parse("2026-11-28T05:30:00.000Z")), "2026-11-27");
  assert.equal(shiftDate(today, -1), "2026-11-27");
  assert.equal(reminderIsDue(today, today), true);
  assert.equal(reminderIsDue("2026-11-27", today), true);
  assert.equal(reminderIsDue("2026-11-20", today), false);
  const sent = [];
  const released = [];
  const due = [
    { id: "11111111-1111-4111-8111-111111111111", patient_email: "patient@example.com", due_on: today, drug: "semaglutide" },
    { id: "22222222-2222-4222-8222-222222222222", patient_email: "quiet@example.com", due_on: today, drug: "lisinopril" },
    { id: "33333333-3333-4333-8333-333333333333", patient_email: "patient@example.com", due_on: "2026-11-20", drug: "UTI" },
  ];
  const prefs = [
    { patient_email: "patient@example.com", refill_opt_in: true, opt_out_token: TOKEN },
    { patient_email: "quiet@example.com", refill_opt_in: false, opt_out_token: "cd".repeat(32) },
  ];
  const result = await runRefillReminders({
    due,
    prefs,
    today,
    claim: async () => true,
    send: async (_email, copy) => { sent.push(copy); return { sent: true }; },
    release: async (rows) => released.push(...rows),
  });
  assert.equal(result.sent, 1);
  assert.equal(sent.length, 1);
  assert.match(sent[0].text, /To stop these emails/);
  for (const word of POISON) assert.equal(JSON.stringify(sent[0]).includes(word), false, word);
  assert.equal(released.length, 0);

  const failed = await runRefillReminders({
    due: [due[0]],
    prefs,
    today,
    claim: async () => true,
    send: async () => ({ sent: false }),
    release: async (rows) => released.push(...rows),
  });
  assert.equal(failed.sent, 0);
  assert.equal(released.length, 1);
});

test("a days-supply date is stored without the drug name", async () => {
  const bodies = [];
  const fetchImpl = async (url, init = {}) => {
    bodies.push({ url: String(url), method: init.method || "GET", body: init.body || "" });
    if ((init.method || "GET") === "GET") return jsonResponse([]);
    return new Response("", { status: 201 });
  };
  const saved = await scheduleDaysSupply({
    email: "patient@example.com",
    medId: "med_abc123",
    daysSupply: 30,
    anchor: "2026-11-01",
    patientId: "pat_1",
    name: "semaglutide",
  }, {
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_URL: "https://example.supabase.co" },
    fetchImpl,
  });
  assert.equal(saved.saved, true);
  const post = bodies.find((call) => call.method === "POST");
  const row = JSON.parse(post.body);
  assert.equal(row.due_on, "2026-12-01");
  assert.equal(row.source, "days_supply");
  assert.equal(row.external_key, "med:med_abc123");
  assert.equal(post.body.includes("semaglutide"), false);
  assert.equal(Object.hasOwn(row, "name"), false);
});

test("a later days-supply date moves an earlier unsent refill-task reminder", async () => {
  const patches = [];
  const fetchImpl = async (url, init = {}) => {
    const method = init.method || "GET";
    const u = String(url);
    if (method === "GET" && u.includes("external_key=eq.med")) return jsonResponse([]);
    if (method === "POST") return new Response("", { status: 201 });
    if (method === "PATCH" && u.includes("source=eq.task_completed")) {
      patches.push({ url: u, body: JSON.parse(init.body) });
      return new Response(null, { status: 204 });
    }
    return jsonResponse([]);
  };
  const saved = await scheduleDaysSupply({
    email: "patient@example.com",
    medId: "med_abc123",
    daysSupply: 90,
    anchor: "2026-11-01",
    patientId: "pat_1",
    name: "semaglutide",
  }, {
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_URL: "https://example.supabase.co" },
    fetchImpl,
  });
  assert.equal(saved.saved, true);
  assert.equal(patches.length, 1);
  assert.equal(patches[0].body.due_on, "2027-01-30");
  assert.match(patches[0].url, /source=eq\.task_completed/);
  assert.match(patches[0].url, /reminded_at=is\.null/);
  assert.equal(JSON.stringify(patches).includes("semaglutide"), false);
});

test("opt-out clears the preference and the page does not show an email", async () => {
  const patches = [];
  const fetchImpl = async (url, init = {}) => {
    if ((init.method || "GET") === "GET") return jsonResponse([{ patient_email: "patient@example.com" }]);
    patches.push(JSON.parse(init.body));
    return new Response(null, { status: 204 });
  };
  const saved = await optOutByToken(TOKEN, {
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_URL: "https://example.supabase.co" },
    fetchImpl,
  });
  assert.equal(saved.ok, true);
  assert.equal(patches[0].refill_opt_in, false);
  assert.equal(JSON.stringify(patches).includes("semaglutide"), false);
  const bad = await optOutByToken("not-a-token", { env: { SUPABASE_SERVICE_ROLE_KEY: "x" } });
  assert.equal(bad.reason, "bad_token");

  const pages = [];
  const res = {
    statusCode: 200,
    setHeader() {},
    end(body) { pages.push(body); },
  };
  await handleOptOut({ method: "GET", url: "/api/refill-opt-out?token=" + TOKEN, headers: { "x-forwarded-for": "203.0.113.9" } }, res, {
    optOut: async () => ({ ok: true }),
  });
  assert.equal(res.statusCode, 200);
  assert.match(pages[0], /Check-in emails are off/);
  assert.equal(pages[0].includes("patient@example.com"), false);
  assert.equal(pages[0].includes("@"), false);

  const failedPages = [];
  const failed = {
    statusCode: 200,
    setHeader() {},
    end(body) { failedPages.push(body); },
  };
  await handleOptOut({ method: "GET", url: "/api/refill-opt-out?token=" + TOKEN, headers: { "x-forwarded-for": "203.0.113.10" } }, failed, {
    optOut: async () => ({ ok: false, reason: "http_500" }),
  });
  assert.equal(failed.statusCode, 503);
  assert.doesNotMatch(failedPages[0], /Check-in emails are off/);
  assert.match(failedPages[0], /still on/);
  assert.equal(failedPages[0].includes("@"), false);
});

test("the refill cron uses the bearer secret and a daily schedule", async () => {
  const missing = await refillCron(new Request("https://ispry.ai/api/refill-reminder"), { env: {} });
  assert.equal(missing.status, 503);
  let ran = 0;
  const denied = await refillCron(new Request("https://ispry.ai/api/refill-reminder", {
    headers: { authorization: "Bearer wrong" },
  }), { env: { CRON_SECRET: "cron-secret-value" }, sweep: async () => { ran += 1; return { sent: 1 }; } });
  assert.equal(denied.status, 401);
  assert.equal(ran, 0);
  const ok = await refillCron(new Request("https://ispry.ai/api/refill-reminder", {
    headers: { authorization: "Bearer cron-secret-value" },
  }), { env: { CRON_SECRET: "cron-secret-value" }, sweep: async () => { ran += 1; return { sent: 2 }; } });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.deepEqual(body, { ok: true, sent: 2 });
  assert.equal(JSON.stringify(body).includes("cron-secret-value"), false);
  const vercel = JSON.parse(await readFile(path.join(import.meta.dirname, "..", "vercel.json"), "utf8"));
  const cron = vercel.crons.find((item) => item.path === "/api/refill-reminder");
  assert.equal(cron.schedule, "0 14 * * *");
  assert.equal(vercel.functions["api/refill-reminder.js"].maxDuration, 15);
});

test("filing an intake sends the received email and not the visit summary", async () => {
  const prev = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_FROM: process.env.NOTIFY_FROM,
  };
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.NOTIFY_FROM = "iSpry <notify@ispry.ai>";
  const real = globalThis.fetch;
  const mailed = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    if (u.includes("api.resend.com")) {
      mailed.push(JSON.parse(init.body));
      return jsonResponse({ id: "em_1" });
    }
    if (u.includes("ispry_status_notices")) return new Response("", { status: 201 });
    if (u.includes("ispry_review_queue") && method === "POST") {
      return jsonResponse([{
        id: "11111111-1111-4111-8111-111111111111",
        status: "queued",
        source: "intake",
        patient_email: "patient@example.com",
      }], 201);
    }
    return jsonResponse([]);
  };
  try {
    const out = await noteIntakeFiled({
      email: "patient@example.com",
      patientId: "pat_1",
      taskId: "task_abc123",
    });
    assert.equal(out.queued, true);
    assert.equal(out.mailed, true);
    assert.equal(mailed.length, 1);
    assert.match(mailed[0].subject, /we received your request/);
    assert.equal(`${mailed[0].subject}\n${mailed[0].text}`.includes("visit summary"), false);
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a visit summary email is sent when the visit task is completed, without the note", async () => {
  const prev = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_FROM: process.env.NOTIFY_FROM,
  };
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.NOTIFY_FROM = "iSpry <notify@ispry.ai>";
  const real = globalThis.fetch;
  const mailed = [];
  const row = {
    id: "11111111-1111-4111-8111-111111111111",
    status: "queued",
    source: "stripe_visit",
    patient_email: "patient@example.com",
    akute_patient_id: "pat_1",
    akute_task_id: "task_abc123",
    submitted_at: "2026-11-20T15:00:00.000Z",
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    if (u.includes("api.resend.com")) {
      mailed.push(JSON.parse(init.body));
      return jsonResponse({ id: "em_1" });
    }
    if (u.includes("ispry_task_meta") || u.includes("ispry_refill_due")) return jsonResponse([]);
    if (u.includes("ispry_status_notices")) return new Response("", { status: 201 });
    if (u.includes("ispry_review_queue") && method === "GET") return jsonResponse([row]);
    if (u.includes("ispry_review_queue") && method === "PATCH") return jsonResponse([{ ...row, status: "reviewed" }]);
    return jsonResponse([]);
  };
  try {
    const out = await applyAkuteEvent({
      resource_type: "Tasks",
      event_type: "update",
      patient_id: "pat_1",
      data: { id: "task_abc123", status: "completed", description: "Problem: sore throat semaglutide" },
    }, { now: Date.parse("2026-11-28T18:00:00.000Z") });
    assert.equal(out.reviewed, true);
    assert.equal(out.summary, true);
    assert.equal(mailed.length, 2);
    for (const mail of mailed) {
      const content = `${mail.subject}\n${mail.text}`;
      for (const word of POISON) assert.equal(content.includes(word), false, word);
      assert.equal(content.includes("@"), false);
    }
    assert.match(mailed.map((mail) => mail.subject).join("\n"), /your visit summary is ready/);
    assert.match(mailed.map((mail) => mail.text).join("\n"), /portal\.akutehealth\.com\/login/);
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a prescription update does not send the visit summary before the task is completed", async () => {
  const prev = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_FROM: process.env.NOTIFY_FROM,
  };
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.NOTIFY_FROM = "iSpry <notify@ispry.ai>";
  const real = globalThis.fetch;
  const mailed = [];
  const row = {
    id: "11111111-1111-4111-8111-111111111111",
    status: "queued",
    source: "stripe_visit",
    patient_email: "patient@example.com",
    akute_patient_id: "pat_1",
    akute_task_id: "task_abc123",
    submitted_at: "2026-11-20T15:00:00.000Z",
  };
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    if (u.includes("api.resend.com")) {
      mailed.push(JSON.parse(init.body));
      return jsonResponse({ id: "em_1" });
    }
    if (u.includes("ispry_task_meta") || u.includes("ispry_refill_due")) return jsonResponse([]);
    if (u.includes("ispry_status_notices")) return new Response("", { status: 201 });
    if (u.includes("ispry_review_queue") && method === "GET") return jsonResponse([row]);
    if (u.includes("ispry_review_queue") && method === "PATCH") return jsonResponse([{ ...row, status: "reviewed" }]);
    return jsonResponse([]);
  };
  try {
    const out = await applyAkuteEvent({
      resource_type: "Medications",
      event_type: "update",
      patient_id: "pat_1",
      data: { id: "med_abc123", status: "sent", name: "semaglutide", days_supply: 30, written_date: "2026-11-01" },
    }, { now: Date.parse("2026-11-28T18:00:00.000Z") });
    assert.equal(out.rx_sent, true);
    assert.equal(out.summary, undefined);
    const subjects = mailed.map((mail) => mail.subject).join("\n");
    assert.doesNotMatch(subjects, /visit summary is ready/);
    for (const mail of mailed) {
      for (const word of POISON) assert.equal(`${mail.subject}\n${mail.text}`.includes(word), false, word);
    }
    row.status = "reviewed";
    const before = mailed.length;
    const completed = await applyAkuteEvent({
      resource_type: "Tasks",
      event_type: "update",
      patient_id: "pat_1",
      data: { id: "task_abc123", status: "completed", description: "Problem: sore throat semaglutide" },
    }, { now: Date.parse("2026-11-28T19:00:00.000Z") });
    assert.equal(completed.summary, true);
    assert.match(mailed.slice(before).map((mail) => mail.subject).join("\n"), /your visit summary is ready/);
    for (const mail of mailed.slice(before)) {
      for (const word of POISON) assert.equal(`${mail.subject}\n${mail.text}`.includes(word), false, word);
    }
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

function memberFetch(state) {
  return async (url, init = {}) => {
    const u = String(url);
    const method = init.method || "GET";
    state.calls.push({ url: u, method, body: init.body || "" });
    if (u.includes("/auth/v1/user")) {
      return jsonResponse({
        id: "11111111-1111-4111-8111-111111111111",
        email: "patient@example.com",
        email_confirmed_at: "2026-01-01T00:00:00.000Z",
      });
    }
    if (u.includes("challenges.cloudflare.com")) return jsonResponse({ success: state.turnstile !== false });
    if (u.includes("ispry_memberships")) {
      return jsonResponse([{
        email: "patient@example.com",
        status: "none",
        updated_at: new Date().toISOString(),
        status_at: new Date().toISOString(),
        cancel_at_period_end: false,
      }]);
    }
    if (u.includes("ispry_requests")) {
      return jsonResponse([{
        created_at: state.paidAt,
        decision: state.decision || null,
        refund_status: state.refund || null,
      }]);
    }
    if (u.includes("/patients")) return jsonResponse([{ id: "pat_1", email: "patient@example.com" }]);
    if (u.includes("/tasks")) return jsonResponse({ id: "task_abc123" });
    if (u.includes("api.resend.com")) {
      state.mail.push(JSON.parse(init.body));
      return jsonResponse({ id: "em_1" });
    }
    if (u.includes("ispry_review_queue") && method === "POST") {
      return jsonResponse([{
        id: "44444444-4444-4444-8444-444444444444",
        status: "queued",
        patient_email: "patient@example.com",
        source: "visit_question",
      }], 201);
    }
    if (method === "POST") return new Response("", { status: 201 });
    return jsonResponse([]);
  };
}

test("a signed-in one-time patient can ask inside the window, and the email stays generic", async () => {
  const prev = {
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    AKUTE_API_KEY: process.env.AKUTE_API_KEY,
    AKUTE_USER_ID: process.env.AKUTE_USER_ID,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_TO: process.env.NOTIFY_TO,
    NOTIFY_FROM: process.env.NOTIFY_FROM,
    TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
  };
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-role-test";
  process.env.AKUTE_API_KEY = "akute-test";
  process.env.AKUTE_USER_ID = "physician-user";
  process.env.RESEND_API_KEY = "re_test_key";
  process.env.NOTIFY_TO = "office@example.com";
  process.env.NOTIFY_FROM = "iSpry <notify@ispry.ai>";
  delete process.env.TURNSTILE_SITE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  const real = globalThis.fetch;
  const state = { calls: [], mail: [], paidAt: new Date().toISOString() };
  globalThis.fetch = memberFetch(state);
  const question = "Following up on my visit from last week semaglutide";
  try {
    const closedState = { ...state, calls: [], mail: [], paidAt: new Date(Date.now() - 8 * DAY).toISOString() };
    globalThis.fetch = memberFetch(closedState);
    const closed = await callMember({
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.21", authorization: "Bearer " + "t".repeat(40) },
      body: { kind: "question", message: question, in_tennessee: true },
    });
    assert.equal(closed.status, 402);
    assert.equal(closed.body.code, "question_window_closed");
    assert.equal(closedState.calls.some((call) => call.url.includes("/tasks")), false);

    globalThis.fetch = memberFetch(state);
    const refill = await callMember({
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.22", authorization: "Bearer " + "t".repeat(40) },
      body: { kind: "refill", message: question, in_tennessee: true },
    });
    assert.equal(refill.status, 402);
    assert.equal(refill.body.code, "membership_inactive");

    state.calls = [];
    state.mail = [];
    const ok = await callMember({
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.23", authorization: "Bearer " + "t".repeat(40) },
      body: { kind: "question", message: question, in_tennessee: true },
    });
    assert.equal(ok.status, 200);
    assert.equal(ok.body.ok, true);
    const task = state.calls.find((call) => call.url.includes("/tasks") && call.method === "POST");
    assert.match(task.body, /semaglutide/);
    for (const mail of state.mail) {
      const content = `${mail.subject}\n${mail.text}`;
      for (const word of POISON) assert.equal(content.includes(word), false, word);
      assert.equal(content.includes("@"), false);
    }
    assert.match(state.mail.map((mail) => mail.text).join("\n"), /follow-up question about a one-time visit/);
    assert.equal(state.calls.some((call) => call.method === "POST" && call.url.includes("ispry_requests")), false);

    process.env.TURNSTILE_SITE_KEY = "site-key";
    process.env.TURNSTILE_SECRET_KEY = "secret-key";
    const botState = { calls: [], mail: [], paidAt: new Date().toISOString(), turnstile: false };
    globalThis.fetch = memberFetch(botState);
    const bot = await callMember({
      method: "POST",
      headers: { "x-forwarded-for": "203.0.113.24", authorization: "Bearer " + "t".repeat(40) },
      body: { kind: "question", message: question, in_tennessee: true, turnstile_token: "bad-token" },
    });
    assert.equal(bot.status, 403);
    assert.equal(bot.body.error, "bot_check");
    assert.equal(botState.calls.some((call) => call.url.includes("/tasks")), false);
  } finally {
    globalThis.fetch = real;
    for (const [k, v] of Object.entries(prev)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("a receipt is only for the signed-in patient's own charge", async () => {
  assert.deepEqual(practiceIds({}), { taxId: "", npi: "" });
  assert.equal(practiceIds({ PRACTICE_TAX_ID: "Wilbur", PRACTICE_NPI: "not-an-npi" }).taxId, "");
  assert.equal(practiceIds({ PRACTICE_TAX_ID: "12-3456789", PRACTICE_NPI: "1234567893" }).npi, "1234567893");
  const created = Math.floor(Date.parse("2026-11-02T18:00:00.000Z") / 1000);
  const customers = [{ id: "cus_mine12345", email: "patient@example.com" }];
  const items = itemsFromStripe({
    email: "patient@example.com",
    customers,
    invoices: [{
      id: "in_12345678",
      status: "paid",
      amount_paid: 10000,
      created,
      customer: "cus_mine12345",
      subscription: "sub_123",
      billing_reason: "subscription_cycle",
      description: "semaglutide",
      metadata: { condition: "UTI" },
    }],
    charges: [
      {
        id: "ch_12345678",
        paid: true,
        amount: 4900,
        amount_refunded: 0,
        created: created + 10,
        customer: "cus_mine12345",
        description: "lisinopril tablet",
      },
      {
        id: "ch_other1234",
        paid: true,
        amount: 4900,
        created,
        customer: "cus_other1234",
        description: "Jane Doe",
      },
      {
        id: "ch_hold12345",
        paid: true,
        captured: false,
        amount: 4900,
        created,
        customer: "cus_mine12345",
        description: "authorization hold",
      },
    ],
  });
  assert.equal(items.length, 2);
  assert.equal(items.some((item) => item.id === "ch_other1234"), false);
  assert.equal(items.some((item) => item.id === "ch_hold12345"), false);
  const blob = JSON.stringify(items);
  for (const word of POISON) assert.equal(blob.includes(word), false, word);
  assert.equal(items.find((item) => item.id === "ch_12345678").description, "Telehealth medical visit");
  assert.equal(items.find((item) => item.id === "ch_12345678").amount, "$49.00");
  assert.equal(items.find((item) => item.id === "in_12345678").kind, "membership");
  assert.equal(chargeOwnedBy(customers, "cus_other1234", "patient@example.com"), false);
  assert.equal(chargeOwnedBy(customers, "cus_mine12345", "other@example.com"), false);

  const doc = receiptDocument({
    id: "ch_12345678",
    amount_cents: 4900,
    created,
    kind: "visit",
    email: "patient@example.com",
    description: "semaglutide",
    env: { PRACTICE_TAX_ID: "12-3456789", PRACTICE_NPI: "1234567893" },
  });
  assert.match(doc, /<h1>iSpry<\/h1>/);
  assert.match(doc, /Telehealth medical visit/);
  assert.match(doc, /\$49\.00/);
  assert.match(doc, /Tax ID/);
  assert.match(doc, /12-3456789/);
  assert.match(doc, /1234567893/);
  assert.match(doc, /depends on your plan/);
  assert.equal(doc.includes("semaglutide"), false);
  const plain = receiptDocument({
    id: "ch_12345678",
    amount_cents: 4900,
    created,
    email: "patient@example.com",
    env: {},
  });
  assert.equal(plain.includes("Tax ID"), false);
  assert.equal(plain.includes("NPI"), false);

  const calls = [];
  const stripe = async (url) => {
    calls.push(String(url));
    const u = String(url);
    if (u.includes("/customers")) return jsonResponse({ data: customers });
    if (u.includes("/charges/ch_other")) {
      return jsonResponse({
        id: "ch_other1234",
        customer: "cus_other1234",
        paid: true,
        amount: 4900,
        created,
        description: "semaglutide",
      });
    }
    if (u.includes("/charges/ch_12345678")) {
      return jsonResponse({
        id: "ch_12345678",
        customer: "cus_mine12345",
        paid: true,
        amount: 4900,
        created,
        description: "lisinopril",
      });
    }
    return jsonResponse({ data: [] });
  };
  const noSession = await new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader(k, v) { this.headers[k] = v; }, end(body) { resolve({ status: this.statusCode, body }); } };
    handleReceipt({ method: "GET", url: "/api/receipt", headers: { "x-forwarded-for": "203.0.113.40" } }, res, {
      env: { STRIPE_SECRET_KEY: "sk_test_secret" },
      sessionUser: async () => null,
      fetchImpl: stripe,
    });
  });
  assert.equal(noSession.status, 401);
  assert.equal(calls.length, 0);

  const foreign = await new Promise((resolve) => {
    const res = { statusCode: 200, headers: {}, setHeader() {}, end(body) { resolve({ status: this.statusCode, body }); } };
    handleReceipt({ method: "GET", url: "/api/receipt?id=ch_other1234", headers: { "x-forwarded-for": "203.0.113.41" } }, res, {
      env: { STRIPE_SECRET_KEY: "sk_test_secret" },
      sessionUser: async () => ({ id: "u", email: "patient@example.com" }),
      fetchImpl: stripe,
    });
  });
  assert.equal(foreign.status, 404);
  assert.equal(foreign.body.includes("semaglutide"), false);

  const own = await new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body, type: this.headers["Content-Type"] }); },
    };
    handleReceipt({ method: "GET", url: "/api/receipt?id=ch_12345678", headers: { "x-forwarded-for": "203.0.113.42" } }, res, {
      env: { STRIPE_SECRET_KEY: "sk_test_secret", PRACTICE_TAX_ID: "12-3456789" },
      sessionUser: async () => ({ id: "u", email: "patient@example.com" }),
      fetchImpl: stripe,
    });
  });
  assert.equal(own.status, 200);
  assert.match(own.type, /text\/html/);
  assert.match(own.body, /Telehealth medical visit/);
  assert.match(own.body, /\$49\.00/);
  assert.match(own.body, /iSpry/);
  assert.equal(own.body.includes("lisinopril"), false);
  assert.equal(own.body.includes("sk_test_secret"), false);
});

test("follow-up tables are locked down and My care exposes the new actions", async () => {
  const sql = await readFile(
    path.join(import.meta.dirname, "..", "supabase/migrations/20261128220000_ispry_care_followup.sql"),
    "utf8",
  );
  for (const table of ["ispry_task_meta", "ispry_care_prefs", "ispry_refill_due"]) {
    assert.match(sql, new RegExp(`alter table public\\.${table} enable row level security`));
    assert.match(sql, new RegExp(`revoke all on table public\\.${table} from public, anon, authenticated`));
  }
  assert.match(sql, /drop constraint if exists ispry_review_queue_source_check/);
  assert.match(sql, /drop constraint if exists ispry_status_notices_key_check/);
  assert.match(sql, /drop constraint if exists ispry_status_notices_kind_check/);
  for (const source of ["intake", "member_request", "stripe_visit", "stripe_membership", "visit_question"]) {
    assert.match(sql, new RegExp(`'${source}'::text`));
  }
  for (const kind of ["received", "reviewed", "rx_sent", "summary"]) {
    assert.match(sql, new RegExp(`'${kind}'::text`));
  }
  assert.doesNotMatch(sql, /ispry_requests_decision_check/);
  assert.doesNotMatch(sql, /ispry_requests_capture_status_check/);
  assert.doesNotMatch(sql, /create policy/i);
  assert.doesNotMatch(sql, /drug_name|medication_name|symptom|diagnosis/i);
  const html = await readFile(path.join(import.meta.dirname, "..", "public/member.html"), "utf8");
  assert.match(html, /id="mVisitQForm"/);
  assert.match(html, /id="mRefillOpt"/);
  assert.match(html, /id="mReceipts"/);
  assert.match(html, /depends on your plan/);
  const client = await readFile(path.join(import.meta.dirname, "..", "public/member.js"), "utf8");
  assert.match(client, /turnstile_token/);
  assert.match(client, /action: "refill_pref"/);
  assert.match(client, /Authorization/);
  assert.doesNotMatch(`${html}\n${client}\n${sql}`, /Wilbur|Merrick|will\.jpg|PLLC/);
});
