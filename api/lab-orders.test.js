import test from "node:test";
import assert from "node:assert/strict";
import { createHmac, randomInt } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { POST as akutePOST } from "./akute-webhook.js";
import { healthBody } from "./health.js";
import { handleLabOrders } from "./lab-orders.js";
import {
  applyLabEvent,
  buildLabOrderBody,
  labMailIsSafe,
  labResultCopy,
  planLabEvent,
  publicLabOrder,
  sendLabResultEmail,
} from "./_lib/lab-orders.js";

const REQ = "22222222-2222-4222-8222-222222222222";
const ORDER = "33333333-3333-4333-8333-333333333333";
const ACTOR = "11111111-1111-4111-8111-111111111111";
const CMP = {
  system: "urn:uuid:f:e90f6150fc112badf159be4f",
  code: "19115",
  display: "COMPREHENSIVE METABOLIC PANEL W/O ALT AND eGFR",
};
const ACCOUNT = "ACCT-9911";
const PERFORMER = "f-e20f61500ba128d340068ff6";

function labEnv(extra = {}) {
  return {
    AKUTE_API_KEY: "akute-test-key",
    AKUTE_USER_ID: "physician-user",
    AKUTE_LAB_PARTNER: "labcorp",
    AKUTE_LAB_PERFORMER_ID: PERFORMER,
    AKUTE_LAB_ACCOUNT: ACCOUNT,
    AKUTE_LAB_PANELS: JSON.stringify({ cmp: [CMP] }),
    PHYSICIAN_EMAILS: "physician@example.com",
    SUPABASE_URL: "https://example.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-test",
    ...extra,
  };
}

function partner() {
  return {
    id: "labcorp",
    performerId: PERFORMER,
    account: ACCOUNT,
    orderingUserId: "physician-user",
    panels: { cmp: [CMP] },
  };
}

function call(req = {}, deps = {}) {
  const headers = {
    origin: "https://ispry.ai",
    "x-forwarded-for": `203.0.113.${randomInt(1, 250)}`,
    ...(req.headers || {}),
  };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, raw: String(body), body: JSON.parse(body) }); },
    };
    handleLabOrders({ url: "/api/lab-orders", ...req, headers }, res, deps);
  });
}

function physicianDeps(store, extra = {}) {
  return {
    env: labEnv(extra.env),
    sessionUser: async () => extra.user || { id: ACTOR, email: "physician@example.com", role: "" },
    ...store,
  };
}

function sign(raw, secret, t) {
  const v1 = createHmac("sha256", secret).update(`${t}.${raw}`).digest("hex");
  return `t=${t},v1=${v1}`;
}

test("the Akute order body is the documented electronic lab order", () => {
  const built = buildLabOrderBody({
    patientId: "pat_1",
    panelId: "cmp",
    partner: partner(),
    billing: "patient",
    diagnoses: ["E11.65"],
  });
  assert.deepEqual(built.body, {
    patient_id: "pat_1",
    procedures: [CMP],
    billing_type: "patient",
    delivery_option: "electronic",
    ordering_user_id: "physician-user",
    performer_organization_id: PERFORMER,
    account_number: ACCOUNT,
    diagnoses: ["E11.65"],
  });
  const plain = buildLabOrderBody({
    patientId: "pat_1",
    panelId: "cmp",
    partner: partner(),
    billing: "patient",
  });
  assert.equal(Object.hasOwn(plain.body, "diagnoses"), false);
  assert.equal(plain.body.delivery_option, "electronic");
});

test("only a physician can order a lab, and the Akute payload ignores free text", async () => {
  let placed = 0;
  const denied = await call({
    method: "POST",
    body: { request_id: REQ, panel_id: "cmp", diagnosis: "sore throat", note: "semaglutide" },
  }, {
    env: labEnv(),
    sessionUser: async () => null,
    placeOrder: async () => { placed += 1; return { id: "ord_abc123" }; },
  });
  assert.equal(denied.status, 401);
  assert.equal(placed, 0);

  const patient = await call({
    method: "POST",
    body: { request_id: REQ, panel_id: "cmp", email: "patient@example.com" },
  }, {
    env: labEnv(),
    sessionUser: async () => ({ id: ACTOR, email: "patient@example.com", role: "" }),
    placeOrder: async () => { placed += 1; return { id: "ord_abc123" }; },
  });
  assert.equal(patient.status, 403);
  assert.equal(placed, 0);
  assert.equal(patient.raw.includes("patient@example.com"), false);
  assert.equal(patient.raw.includes("semaglutide"), false);

  const role = await call({
    method: "POST",
    body: {
      request_id: REQ,
      panel_id: "cmp",
      diagnosis: "E11.9 sore throat",
      procedures: [{ code: "999", display: "FREE TEXT" }],
      note: "patient@example.com semaglutide",
    },
  }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({ row: null }),
    insertOrder: async (row) => ({ row: { ...row, id: ORDER } }),
    updateOrder: async (id, patch) => ({ row: { id, request_id: REQ, panel_id: "cmp", lab_partner: "labcorp", ...patch } }),
    placeOrder: async (body) => {
      placed += 1;
      assert.deepEqual(body.procedures, [CMP]);
      assert.equal(body.patient_id, "pat_1");
      assert.equal(body.ordering_user_id, "physician-user");
      assert.equal(body.performer_organization_id, PERFORMER);
      assert.equal(body.account_number, ACCOUNT);
      assert.equal(body.delivery_option, "electronic");
      assert.equal(body.billing_type, "patient");
      const raw = JSON.stringify(body);
      assert.equal(raw.includes("FREE TEXT"), false);
      assert.equal(raw.includes("sore"), false);
      assert.equal(raw.includes("semaglutide"), false);
      assert.equal(raw.includes("@"), false);
      assert.equal(raw.includes("999"), false);
      return { id: "ord_abc123" };
    },
  }, { env: { PHYSICIAN_EMAILS: "" }, user: { id: ACTOR, email: "cover@example.com", role: "physician" } }));
  assert.equal(role.status, 200);
  assert.equal(role.body.order.panel_id, "cmp");
  assert.equal(role.body.order.akute_order_id, "ord_abc123");
  assert.equal(role.body.order.status, "ordered");
  assert.equal(role.raw.includes("patient@example.com"), false);
  assert.equal(role.raw.includes(ACCOUNT), false);
  assert.equal(placed, 1);

  const noOrigin = await call({
    method: "POST",
    headers: { origin: "" },
    body: { request_id: REQ, panel_id: "cmp" },
  }, { sessionUser: async () => { throw new Error("should not run"); } });
  assert.equal(noOrigin.status, 403);
});

test("a pending Akute response is stored, and a repeat click does not order twice", async () => {
  const pending = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({ row: null }),
    insertOrder: async (row) => {
      assert.equal(row.patient_email, "patient@example.com");
      assert.equal(row.panel_id, "cmp");
      assert.equal(row.diagnosis, undefined);
      assert.equal(row.interpretation, undefined);
      return { row: { ...row, id: ORDER } };
    },
    updateOrder: async (id, patch) => ({
      row: { id, request_id: REQ, panel_id: "cmp", lab_partner: "labcorp", patient_email: "patient@example.com", ...patch },
    }),
    placeOrder: async () => ({ request_id: "req_abc123" }),
  }));
  assert.equal(pending.status, 200);
  assert.equal(pending.body.order.status, "pending");
  assert.equal(pending.body.order.akute_request_id, "req_abc123");
  assert.equal(pending.body.order.akute_order_id, null);

  let placed = 0;
  const again = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({
      row: {
        id: ORDER,
        request_id: REQ,
        panel_id: "cmp",
        lab_partner: "labcorp",
        status: "ordered",
        akute_order_id: "ord_abc123",
        created_at: "2026-11-29T12:00:00.000Z",
      },
    }),
    placeOrder: async () => { placed += 1; return { id: "ord_new" }; },
  }));
  assert.equal(again.status, 200);
  assert.equal(again.body.duplicate, true);
  assert.equal(again.body.order.akute_order_id, "ord_abc123");
  assert.equal(placed, 0);
  assert.equal(again.raw.includes("patient@"), false);
});

test("an unknown panel, an ineligible visit, and a leaked Akute error stay off the response", async () => {
  const unknown = await call({ method: "POST", body: { request_id: REQ, panel_id: "custom note" } }, physicianDeps({
    placeOrder: async () => { throw new Error("should not order"); },
  }));
  assert.equal(unknown.status, 400);

  const ineligible = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "ineligible" } }),
    placeOrder: async () => { throw new Error("should not order"); },
  }));
  assert.equal(ineligible.status, 409);
  assert.equal(ineligible.body.error, "request_ineligible");

  const failed = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({ row: null }),
    insertOrder: async (row) => ({ row: { ...row, id: ORDER } }),
    updateOrder: async (id, patch) => {
      assert.equal(patch.status, "failed");
      return { row: { id, request_id: REQ, panel_id: "cmp", lab_partner: "labcorp", ...patch } };
    },
    placeOrder: async () => { throw new Error("Akute POST /orders -> 400 glucose 450 patient@example.com semaglutide"); },
  }));
  assert.equal(failed.status, 502);
  assert.equal(failed.body.error, "akute_rejected");
  assert.equal(failed.raw.includes("glucose"), false);
  assert.equal(failed.raw.includes("semaglutide"), false);
  assert.equal(failed.raw.includes("@"), false);
});

test("the physician list shows panel names and hides procedure codes", async () => {
  const listed = await call({ method: "GET", url: "/api/lab-orders" }, physicianDeps({
    listOrders: async () => ({
      orders: [publicLabOrder({
        id: ORDER,
        request_id: REQ,
        panel_id: "cmp",
        lab_partner: "labcorp",
        status: "ordered",
        patient_email: "patient@example.com",
        akute_order_id: "ord_abc123",
        interpretation: "GLUCOSE 450",
        created_at: "2026-11-29T12:00:00.000Z",
      })],
    }),
  }));
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.body.panels.map((panel) => panel.id), ["cmp", "lipid", "a1c", "tsh", "cbc"]);
  assert.deepEqual(listed.body.panels.find((panel) => panel.id === "cmp").partners, ["labcorp"]);
  assert.deepEqual(listed.body.panels.find((panel) => panel.id === "lipid").partners, []);
  assert.equal(listed.body.orders[0].panel_id, "cmp");
  assert.equal(listed.raw.includes("19115"), false);
  assert.equal(listed.raw.includes("GLUCOSE"), false);
  assert.equal(listed.raw.includes("patient@example.com"), false);
  assert.equal(listed.raw.includes(ACCOUNT), false);

  const probe = await call({ method: "GET", url: "/api/lab-orders?check=1" }, { env: labEnv() });
  assert.equal(probe.status, 200);
  assert.equal(probe.body.lab_configured, true);
  assert.equal(probe.body.ok, true);
  assert.equal(probe.raw.includes(ACCOUNT), false);
  assert.equal(probe.raw.includes("19115"), false);
  assert.equal(probe.raw.includes("service-role-test"), false);
  assert.equal(probe.raw.includes("akute-test-key"), false);
});

test("a quest order uses the quest performer when both labs are configured", async () => {
  let performer = "";
  const both = {
    billing_type: "patient",
    diagnoses: ["R73.03"],
    partners: {
      labcorp: {
        performer_organization_id: PERFORMER,
        account_number: ACCOUNT,
        panels: { cmp: [CMP] },
      },
      quest: {
        performer_organization_id: "quest-org-1",
        account_number: "Q-100",
        panels: { cmp: [{ ...CMP, code: "10231", display: "COMPREHENSIVE METABOLIC PANEL" }] },
      },
    },
  };
  const missing = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    placeOrder: async () => { throw new Error("should ask for a partner"); },
  }, { env: { AKUTE_LAB_CONFIG: JSON.stringify(both), AKUTE_LAB_PARTNER: "" } }));
  assert.equal(missing.status, 400);
  assert.equal(missing.body.error, "partner_required");

  const ordered = await call({
    method: "POST",
    body: { request_id: REQ, panel_id: "cmp", partner: "quest", diagnosis: "sore throat" },
  }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({ row: null }),
    insertOrder: async (row) => ({ row: { ...row, id: ORDER } }),
    updateOrder: async (id, patch) => ({ row: { id, request_id: REQ, panel_id: "cmp", lab_partner: "quest", ...patch } }),
    placeOrder: async (body) => {
      performer = body.performer_organization_id;
      assert.equal(body.account_number, "Q-100");
      assert.deepEqual(body.diagnoses, ["R73.03"]);
      assert.equal(JSON.stringify(body).includes("sore"), false);
      return { id: "ord_quest1" };
    },
  }, { env: { AKUTE_LAB_CONFIG: JSON.stringify(both), AKUTE_LAB_PARTNER: "" } }));
  assert.equal(ordered.status, 200);
  assert.equal(performer, "quest-org-1");
  assert.equal(ordered.body.order.partner, "quest");
});

test("lab result plans keep ids only, and the portal email has no clinical text", async () => {
  const plan = planLabEvent({
    resource_type: "Diagnostic Reports",
    event_type: "create",
    patient_id: "pat_1",
    data: {
      id: "rep_abc123",
      order_id: "ord_abc123",
      status: "final",
      interpretation: "Above critical high",
      interpretation_code: "HH",
      value: "450",
      display: "GLUCOSE",
      patient_email: "patient@example.com",
      note: "sore throat semaglutide",
    },
  });
  assert.equal(plan.kind, "results");
  assert.equal(plan.outcome, "results_available");
  assert.equal(plan.reportId, "rep_abc123");
  const planned = JSON.stringify(plan);
  assert.equal(planned.includes("GLUCOSE"), false);
  assert.equal(planned.includes("450"), false);
  assert.equal(planned.includes("critical"), false);
  assert.equal(planned.includes("semaglutide"), false);
  assert.equal(planned.includes("@"), false);

  const failed = planLabEvent({
    resource_type: "Order Requests",
    event_type: "update",
    data: { id: "req_abc123", status: "failed", error: "split specimen glucose 450 semaglutide patient@example.com" },
  });
  assert.equal(failed.status, "failed");
  assert.equal(JSON.stringify(failed).includes("glucose"), false);
  assert.equal(JSON.stringify(failed).includes("@"), false);
  assert.equal(planLabEvent({ resource_type: "Medications", event_type: "update", data: { status: "sent" } }).ignore, "not_lab");

  const copy = labResultCopy();
  assert.match(copy.subject, /a message is waiting in your portal/i);
  assert.match(copy.text, /a message is waiting in your portal/i);
  assert.equal(labMailIsSafe(copy), true);
  assert.equal(copy.text.includes("@"), false);
  assert.doesNotMatch(`${copy.subject}\n${copy.text}`, /\b(cmp|cbc|lipid|a1c|tsh|glucose|hemoglobin)\b/i);

  const emails = [];
  const row = {
    id: ORDER,
    request_id: REQ,
    patient_email: "patient@example.com",
    panel_id: "lipid",
    lab_partner: "labcorp",
    status: "ordered",
    results_email_at: "",
  };
  const sent = await applyLabEvent({
    resource_type: "Diagnostic Reports",
    event_type: "update",
    data: { id: "rep_abc123", order_id: "ord_abc123", status: "Final", interpretation: "GLUCOSE 450 high", display: "Lipid panel" },
  }, {
    findOrder: async () => row,
    updateOrder: async (id, patch) => ({ row: { ...row, ...patch, id } }),
    claimEmail: async () => ({ claimed: true }),
    send: async (to, mail) => { emails.push({ to, mail }); return { sent: true }; },
  });
  assert.equal(sent.results, true);
  assert.equal(emails.length, 1);
  assert.equal(emails[0].to, "patient@example.com");
  assert.match(emails[0].mail.text, /a message is waiting in your portal/i);
  assert.equal(emails[0].mail.text.includes("lipid"), false);
  assert.equal(emails[0].mail.text.includes("GLUCOSE"), false);
  assert.equal(emails[0].mail.text.includes("450"), false);
  assert.equal(emails[0].mail.text.includes("@"), false);

  let mailed = 0;
  const cancelled = await applyLabEvent({
    resource_type: "Diagnostic Reports",
    event_type: "update",
    data: { id: "rep_abc123", status: "entered-in-error", interpretation: "GLUCOSE" },
  }, {
    findOrder: async () => row,
    updateOrder: async (id, patch) => ({ row: { ...row, ...patch, id } }),
    send: async () => { mailed += 1; return { sent: true }; },
  });
  assert.equal(cancelled.status, "cancelled");
  assert.equal(mailed, 0);
});

test("the result webhook rejects a bad signature and emails no chart text", async () => {
  const raw = JSON.stringify({
    resource_type: "Diagnostic Reports",
    event_type: "create",
    data: {
      id: "rep_abc123",
      order_id: "ord_abc123",
      patient_id: "pat_1",
      status: "preliminary",
      interpretation: "Above critical high",
      value: "450",
      display: "GLUCOSE",
      note: "semaglutide",
    },
  });
  const secret = "lab_webhook_secret";
  const t = 1_700_000_000;
  let applied = 0;
  const denied = await akutePOST(new Request("https://ispry.ai/api/akute-webhook", {
    method: "POST",
    headers: { "x-akute-signature": "t=1700000000,v1=deadbeef" },
    body: raw,
  }), {
    env: { AKUTE_LAB_WEBHOOK_SECRET: secret },
    nowSec: t,
    applyLab: async () => { applied += 1; return { ok: true, results: true }; },
  });
  assert.equal(denied.status, 400);
  assert.equal(applied, 0);
  const deniedBody = await denied.json();
  assert.equal(deniedBody.error, "bad_signature");
  assert.equal(JSON.stringify(deniedBody).includes("GLUCOSE"), false);
  assert.equal(JSON.stringify(deniedBody).includes(secret), false);

  const stale = await akutePOST(new Request("https://ispry.ai/api/akute-webhook", {
    method: "POST",
    headers: { "x-akute-signature": sign(raw, secret, t) },
    body: raw,
  }), {
    env: { AKUTE_WEBHOOK_SECRET: secret },
    nowSec: t + 301,
    applyLab: async () => { applied += 1; return { ok: true }; },
  });
  assert.equal(stale.status, 400);
  assert.equal(applied, 0);

  const emails = [];
  const ok = await akutePOST(new Request("https://ispry.ai/api/akute-webhook", {
    method: "POST",
    headers: { "x-akute-signature": sign(raw, secret, t) },
    body: raw,
  }), {
    env: { AKUTE_LAB_WEBHOOK_SECRET: secret },
    nowSec: t,
    applyLabOpts: {
      findOrder: async () => ({
        id: ORDER,
        request_id: REQ,
        patient_email: "patient@example.com",
        panel_id: "cmp",
        status: "ordered",
        results_email_at: "",
      }),
      updateOrder: async (id, patch) => ({
        row: { id, request_id: REQ, panel_id: "cmp", patient_email: "patient@example.com", ...patch },
      }),
      claimEmail: async () => ({ claimed: true }),
      send: async (to, copy) => { emails.push({ to, copy }); return { sent: true }; },
    },
  });
  assert.equal(ok.status, 200);
  const body = await ok.json();
  assert.equal(body.ok, true);
  assert.equal(body.results, true);
  assert.equal(JSON.stringify(body).includes("GLUCOSE"), false);
  assert.equal(JSON.stringify(body).includes("semaglutide"), false);
  assert.equal(emails.length, 1);
  assert.match(emails[0].copy.text, /a message is waiting in your portal/i);
  assert.equal(emails[0].copy.text.includes("GLUCOSE"), false);
  assert.equal(emails[0].copy.text.includes("cmp"), false);
  assert.equal(emails[0].copy.subject.includes("@"), false);
});

test("the Resend body is the portal sentence", async () => {
  let sent;
  const result = await sendLabResultEmail("patient@example.com", labResultCopy(), {
    env: { RESEND_API_KEY: "re_test", NOTIFY_FROM: "iSpry <notify@example.com>" },
    idempotencyKey: `lab-result/${ORDER}`,
    fetchImpl: async (url, init) => {
      assert.equal(url, "https://api.resend.com/emails");
      sent = JSON.parse(init.body);
      assert.equal(init.headers["Idempotency-Key"], `lab-result/${ORDER}`);
      return new Response(JSON.stringify({ id: "email_1" }), { status: 200 });
    },
  });
  assert.equal(result.sent, true);
  assert.deepEqual(sent.to, ["patient@example.com"]);
  assert.match(sent.text, /a message is waiting in your portal/i);
  assert.equal(sent.text.includes("patient@example.com"), false);
  assert.equal(JSON.stringify(sent).includes("19115"), false);
  assert.equal(JSON.stringify(sent).includes("CMP"), false);
  assert.equal(labMailIsSafe({ subject: sent.subject, text: sent.text }), true);
});

test("a submitting row is not ordered twice, and a foreign result stays unmatched", async () => {
  let placed = 0;
  const stuck = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({
      row: {
        id: ORDER,
        request_id: REQ,
        panel_id: "cmp",
        lab_partner: "labcorp",
        status: "submitting",
        updated_at: "2020-01-01T00:00:00.000Z",
        created_at: "2020-01-01T00:00:00.000Z",
      },
    }),
    placeOrder: async () => { placed += 1; return { id: "ord_second" }; },
  }));
  assert.equal(stuck.status, 409);
  assert.equal(stuck.body.error, "in_progress");
  assert.equal(placed, 0);

  const unconfirmed = await call({ method: "POST", body: { request_id: REQ, panel_id: "cmp" } }, physicianDeps({
    loadVisit: async () => ({ row: { id: REQ, email: "patient@example.com", akute_patient_id: "pat_1", decision: "" } }),
    findOpen: async () => ({ row: null }),
    insertOrder: async (row) => ({ row: { ...row, id: ORDER } }),
    updateOrder: async () => ({ row: null }),
    placeOrder: async () => { placed += 1; return { id: "ord_abc123" }; },
  }));
  assert.equal(unconfirmed.status, 503);
  assert.equal(unconfirmed.body.error, "order_unconfirmed");
  assert.equal(placed, 1);

  const calls = [];
  let mailed = 0;
  const foreign = await applyLabEvent({
    resource_type: "Diagnostic Reports",
    event_type: "create",
    patient_id: "pat_1",
    data: { id: "rep_other", order_id: "ord_other", status: "final", interpretation: "GLUCOSE 450" },
  }, {
    env: { SUPABASE_URL: "https://example.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "service-role-test" },
    fetchImpl: async (url, init) => {
      calls.push(String(url));
      if (init?.method && init.method !== "GET") throw new Error("should not write");
      if (String(url).includes("akute_order_id=eq.ord_other")) {
        return new Response("[]", { status: 200 });
      }
      throw new Error(String(url));
    },
    send: async () => { mailed += 1; return { sent: true }; },
  });
  assert.equal(foreign.ignored, "no_order");
  assert.equal(mailed, 0);
  assert.equal(calls.some((url) => url.includes("akute_patient_id=eq.")), false);
  assert.equal(calls.some((url) => url.includes("akute_order_id=eq.ord_other")), true);

  let patch = null;
  const mismatch = await applyLabEvent({
    resource_type: "Diagnostic Reports",
    event_type: "create",
    data: { id: "rep_other", order_id: "ord_other", status: "final", value: "450" },
  }, {
    findOrder: async () => ({
      id: ORDER,
      request_id: REQ,
      patient_email: "patient@example.com",
      panel_id: "cmp",
      status: "ordered",
      akute_order_id: "ord_abc123",
      results_email_at: "",
    }),
    updateOrder: async (_id, body) => { patch = body; return { row: { id: ORDER, request_id: REQ, panel_id: "cmp" } }; },
    send: async () => { mailed += 1; return { sent: true }; },
  });
  assert.equal(mismatch.ignored, "order_mismatch");
  assert.equal(patch, null);
  assert.equal(mailed, 0);
  assert.equal(JSON.stringify(mismatch).includes("GLUCOSE"), false);
});

test("health and the migration expose lab orders without a secret or a browser policy", async () => {
  const body = healthBody(labEnv());
  assert.equal(body.lab_orders, true);
  assert.equal(healthBody({ AKUTE_API_KEY: "akute-test-key" }).lab_orders, false);
  const raw = JSON.stringify(body);
  assert.equal(raw.includes(ACCOUNT), false);
  assert.equal(raw.includes("19115"), false);
  assert.equal(raw.includes("service-role-test"), false);

  const root = path.join(import.meta.dirname, "..");
  const sql = await readFile(path.join(root, "supabase/migrations/20261129010000_ispry_lab_orders.sql"), "utf8");
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.ispry_lab_orders from public, anon, authenticated/);
  assert.match(sql, /grant select, insert, update on table public\.ispry_lab_orders to service_role/);
  assert.doesNotMatch(sql, /create policy/i);
  const schema = sql.replace(/--.*$/gm, "");
  assert.doesNotMatch(schema, /interpretation|result_value|diagnosis/i);
  assert.match(sql, /references public\.ispry_requests/);
  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  assert.equal(vercel.functions["api/lab-orders.js"].maxDuration, 30);

  const publicDir = path.join(root, "public");
  const files = (await readdir(publicDir)).filter((name) => name.endsWith(".html") || name.endsWith(".js"));
  for (const name of files) {
    const text = await readFile(path.join(publicDir, name), "utf8");
    assert.equal(/\bPLLC\b/.test(text), false, name);
    assert.equal(/\bNPI\b/.test(text), false, name);
  }
});
