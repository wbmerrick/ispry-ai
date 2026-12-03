import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { patientPaymentCopy, patientVoidCopy } from "./_lib/notify.js";
import { alertRouteFailure } from "./_lib/alert.js";
import { expiryAlertCopy, runExpiryAlerts } from "./_lib/care-status.js";
import { planStripeEvent } from "./stripe-webhook.js";
import { captureIfAlreadyReviewed, captureThenFinish } from "./_lib/care-flow.js";
import { findByTaskId } from "./_lib/review-queue.js";
import { handleReview } from "./review.js";
import {
  holdState,
  patientVoidIdempotencyKey,
  recordPaidVisit,
  refundIdempotencyKey,
  settleAccepted,
  settleIneligible,
  settlementPlan,
} from "./_lib/refund.js";
import {
  buildVisitCheckoutBody,
  cancelStripeAuthorization,
  captureStripePayment,
  createVisitCheckoutSession,
  openVisitCheckout,
  sessionIsAuthorizationHold,
  visitCaptureKey,
  visitCheckoutKey,
  visitUsesPaymentLink,
  visitVoidKey,
} from "./_lib/visit-checkout.js";
import { publicVisitUrl, visitCheckoutMode } from "./checkout.js";

const REQ = "22222222-2222-4222-8222-222222222222";
const ACTOR = "11111111-1111-4111-8111-111111111111";
const PHI = /patient@example\.com|sinus|uti|sore throat|semaglutide|diagnosis/i;

function visitRow(extra = {}) {
  return {
    id: REQ,
    plan: "visit",
    source: "checkout",
    email: "patient@example.com",
    amount_cents: 7500,
    stripe_payment_intent_id: "pi_abc12345",
    decision: "",
    refund_status: "",
    refund_id: "",
    capture_status: "authorized",
    ...extra,
  };
}

function harness(initial, hooks = {}) {
  let row = initial ? { ...initial } : null;
  const audits = [];
  const physicians = [];
  const patients = [];
  const released = [];
  const stripe = [];
  return {
    audits,
    physicians,
    patients,
    released,
    stripe,
    row: () => row,
    deps: {
      async load() { return row ? { ...row } : null; },
      async save(_id, patch) {
        row = { ...row, ...patch };
        return { ...row };
      },
      async audit(entry) { audits.push(entry); return { saved: true }; },
      async createRefund(args) {
        stripe.push({ op: "refund", ...args });
        return hooks.refund ? hooks.refund(args) : { id: "re_testrefund1", status: "succeeded", charge: "ch_testcharge1" };
      },
      async cancelAuthorization(args) {
        stripe.push({ op: "void", ...args });
        if (hooks.cancel) return hooks.cancel(args);
        return { id: args.paymentIntent, status: "canceled" };
      },
      async captureAuthorization(args) {
        stripe.push({ op: "capture", ...args });
        if (hooks.capture) return hooks.capture(args);
        return { id: args.paymentIntent, status: "succeeded", charge: "ch_testcharge1" };
      },
      async notifyPhysician(msg) { physicians.push(msg); return { sent: true }; },
      async notifyPatient(msg) { patients.push(msg); return { sent: true }; },
      async notifyReleased(msg) { released.push(msg); return { sent: true }; },
      now: () => "2026-11-28T18:00:00.000Z",
    },
  };
}

test("the visit Payment Link is off unless the flag is on", () => {
  assert.equal(visitUsesPaymentLink({}), false);
  assert.equal(visitUsesPaymentLink({ STRIPE_VISIT_USE_PAYMENT_LINK: "0" }), false);
  assert.equal(visitUsesPaymentLink({ STRIPE_VISIT_USE_PAYMENT_LINK: "true" }), true);
  const env = {
    STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_VISIT_URL: "https://buy.stripe.com/test_visit_49",
  };
  assert.equal(visitCheckoutMode(env), "authorize");
  assert.equal(publicVisitUrl(env), "");
  assert.equal(visitCheckoutMode({ ...env, STRIPE_VISIT_USE_PAYMENT_LINK: "1" }), "payment_link");
  assert.equal(publicVisitUrl({ ...env, STRIPE_VISIT_USE_PAYMENT_LINK: "1" }), "https://buy.stripe.com/test_visit_49");
});

test("checkout sessions authorize the card and ignore a condition", async () => {
  const body = buildVisitCheckoutBody({
    requestId: REQ,
    email: "Patient@Example.com",
    patientId: "pat_1",
    condition: "sinus infection",
  });
  const decoded = decodeURIComponent(body.toString());
  assert.match(decoded, /\[capture_method\]=manual/);
  assert.match(decoded, /payment_method_types\[0\]=card/);
  assert.match(decoded, /\[unit_amount\]=7500/);
  assert.match(decoded, new RegExp(`\\[ispry_request_id\\]=${REQ}`));
  assert.doesNotMatch(decoded, /sinus|condition/i);
  const calls = [];
  const created = await createVisitCheckoutSession({
    requestId: REQ,
    email: "patient@example.com",
    patientId: "pat_1",
    env: { STRIPE_SECRET_KEY: "sk_test_example", STRIPE_VISIT_PRICE_ID: "price_abc123" },
    fetchImpl: async (_url, init) => {
      calls.push(init);
      return new Response(JSON.stringify({ id: "cs_test_abc12345", url: "https://checkout.stripe.com/c/pay/cs_test_abc12345" }), { status: 200 });
    },
  });
  assert.equal(created.url, "https://checkout.stripe.com/c/pay/cs_test_abc12345");
  assert.equal(calls[0].headers["Idempotency-Key"], visitCheckoutKey(REQ));
  assert.match(decodeURIComponent(calls[0].body), /\[price\]=price_abc123/);
  assert.doesNotMatch(calls[0].body, PHI);
});

test("a failed authorization falls back to the payment link and alerts once", async () => {
  const store = new Map();
  const notes = [];
  const env = {
    STRIPE_SECRET_KEY: "sk_test_example",
    STRIPE_VISIT_URL: "https://buy.stripe.com/test_visit_49",
    SUPABASE_SERVICE_ROLE_KEY: "",
  };
  const alert = (error) => alertRouteFailure(null, { route: "visit-checkout", error, status: 502 }, {
    notify: async (msg) => { notes.push(msg); return { sent: true }; },
    store,
    now: 1_700_000_000_000,
  });
  let stripeCalls = 0;
  const denied = await openVisitCheckout({
    requestId: REQ,
    email: "patient@example.com",
    patientId: "pat_1",
    env,
    storeReady: async () => ({ ready: true }),
    alert,
    fetchImpl: async () => {
      stripeCalls += 1;
      return new Response(JSON.stringify({ error: { code: "secret_key_required", message: "patient@example.com sinus" } }), { status: 403 });
    },
  });
  assert.equal(denied.fallback, true);
  assert.equal(denied.mode, "payment_link");
  assert.equal(denied.reason, "secret_key_required");
  assert.match(denied.url, /^https:\/\/buy\.stripe\.com\/test_visit_49\?/);
  assert.match(denied.url, /client_reference_id=pat_1/);
  assert.equal(stripeCalls, 1);
  assert.equal(notes.length, 1);
  assert.match(notes[0].text, /secret_key_required/);
  assert.doesNotMatch(`${notes[0].subject}\n${notes[0].text}`, PHI);

  const again = await openVisitCheckout({
    requestId: REQ,
    email: "patient@example.com",
    patientId: "pat_1",
    env,
    storeReady: async () => ({ ready: true }),
    alert,
    fetchImpl: async () => {
      stripeCalls += 1;
      return new Response(JSON.stringify({ error: { code: "secret_key_required" } }), { status: 403 });
    },
  });
  assert.equal(again.fallback, true);
  assert.equal(notes.length, 1);

  let schemaStripe = 0;
  const missing = await openVisitCheckout({
    requestId: REQ,
    email: "patient@example.com",
    patientId: "pat_9",
    env,
    storeReady: async () => ({ ready: false, reason: "schema_missing" }),
    alert: async (error) => {
      notes.push({ schema: error.code });
      return { sent: true };
    },
    fetchImpl: async () => { schemaStripe += 1; return new Response("{}", { status: 500 }); },
  });
  assert.equal(schemaStripe, 0);
  assert.equal(missing.reason, "schema_missing");
  assert.match(missing.url, /client_reference_id=pat_9/);
  assert.equal(notes.at(-1).schema, "schema_missing");
});

test("a missing Stripe secret still returns the visit Payment Link", async () => {
  const opened = await openVisitCheckout({
    requestId: REQ,
    email: "patient@example.com",
    patientId: "pat_1",
    env: {
      STRIPE_SECRET_KEY: "",
      STRIPE_VISIT_URL: "https://buy.stripe.com/test_visit_49",
      SUPABASE_SERVICE_ROLE_KEY: "",
    },
    alert: async () => ({ sent: true }),
  });
  assert.equal(opened.fallback, true);
  assert.equal(opened.mode, "payment_link");
  assert.equal(opened.reason, "stripe_not_configured");
  assert.match(opened.url, /^https:\/\/buy\.stripe\.com\/test_visit_49\?/);
  assert.match(opened.url, /client_reference_id=pat_1/);
  const handoff = await readFile(new URL("./handoff.js", import.meta.url), "utf8");
  assert.match(handoff, /plan === "visit"\) \{\s*\/\/ Includes the case with no Stripe secret/);
  assert.doesNotMatch(handoff, /visitCheckoutMode\(\) === "authorize"/);
});

test("capture and void do nothing to Stripe when the capture columns are missing", async () => {
  const bodies = [];
  const recorded = await recordPaidVisit({
    id: "cs_test_abc12345",
    mode: "payment",
    payment_status: "paid",
    amount_total: 7500,
    payment_intent: "pi_abc12345",
    customer: "cus_abc12345",
    customer_details: { email: "patient@example.com" },
    metadata: { condition: "sinus infection" },
  }, {
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test" },
    supabaseUrl: "https://example.supabase.co",
    fetchImpl: async (_url, init) => {
      const body = JSON.parse(init.body);
      bodies.push(body);
      if (body.capture_status) {
        return new Response(JSON.stringify({
          code: "PGRST204",
          message: "Could not find the 'capture_status' column of 'ispry_requests' in the schema cache",
        }), { status: 400 });
      }
      return new Response(JSON.stringify([{ id: body.id }]), { status: 201 });
    },
  });
  assert.equal(recorded.saved, true);
  assert.equal(bodies.length, 2);
  assert.equal(bodies[1].capture_status, undefined);
  assert.doesNotMatch(JSON.stringify(bodies[1]), /sinus/);

  const open = harness(visitRow({ capture_schema: false, capture_status: "authorized" }));
  const accepted = await settleAccepted(REQ, { id: ACTOR }, open.deps);
  assert.equal(accepted.action, "capture_unavailable");
  assert.equal(open.stripe.length, 0);

  const ineligible = await settleIneligible(REQ, { id: ACTOR }, open.deps);
  assert.equal(ineligible.action, "refunded");
  assert.equal(open.stripe.length, 1);
  assert.equal(open.stripe[0].op, "refund");
});

test("an authorized visit is voided once, and a captured visit is refunded", async () => {
  const open = harness(visitRow());
  const first = await settleIneligible(REQ, { id: ACTOR }, open.deps);
  assert.equal(first.action, "voided");
  assert.equal(first.capture_status, "canceled");
  assert.equal(open.stripe.length, 1);
  assert.equal(open.stripe[0].op, "void");
  assert.equal(open.stripe[0].idempotencyKey, visitVoidKey(REQ));
  assert.equal(open.released[0].idempotencyKey, patientVoidIdempotencyKey(REQ));
  assert.equal(open.released[0].to, "patient@example.com");
  assert.doesNotMatch(patientVoidCopy().text, /symptoms:/i);
  assert.match(patientVoidCopy().text, /were not charged/);
  assert.match(patientVoidCopy().text, /full refund of the iSpry visit fee as soon as the request is found ineligible/);

  const again = await settleIneligible(REQ, { id: ACTOR }, open.deps);
  assert.equal(again.action, "already_voided");
  assert.equal(open.stripe.length, 1);

  const paid = harness(visitRow({ capture_status: "captured", stripe_charge_id: "ch_abc12345" }));
  const refunded = await settleIneligible(REQ, { id: ACTOR }, paid.deps);
  assert.equal(refunded.action, "refunded");
  assert.equal(paid.stripe.length, 1);
  assert.equal(paid.stripe[0].op, "refund");
  assert.equal(paid.stripe[0].idempotencyKey, refundIdempotencyKey(REQ));
  assert.equal(paid.released.length, 0);
});

test("a hold that was already captured falls back to the refund path", async () => {
  const h = harness(visitRow(), {
    cancel() { return { id: "pi_abc12345", status: "succeeded", alreadyCaptured: true, charge: "ch_abc12345" }; },
  });
  const result = await settleIneligible(REQ, { id: ACTOR }, h.deps);
  assert.equal(result.action, "refunded");
  assert.equal(h.stripe.map((call) => call.op).join(","), "void,refund");
  assert.equal(h.stripe[1].idempotencyKey, `ineligible-refund-${REQ}`);
  assert.equal(h.row().capture_status, "captured");
});

test("accepting a visit captures once and a replay does not capture again", async () => {
  const h = harness(visitRow());
  const first = await settleAccepted(REQ, { id: ACTOR }, h.deps);
  assert.equal(first.action, "captured");
  assert.equal(h.stripe.length, 1);
  assert.equal(h.stripe[0].idempotencyKey, visitCaptureKey(REQ));
  assert.equal(h.row().decision, "accepted");
  assert.equal(h.row().capture_status, "captured");
  const second = await settleAccepted(REQ, { id: ACTOR }, h.deps);
  assert.equal(second.action, "already_accepted");
  assert.equal(h.stripe.length, 1);
  assert.equal(holdState(h.row()), "captured");
  assert.equal(settlementPlan(visitRow()).action, "void");
  assert.equal(settlementPlan(visitRow({ capture_status: "" })).action, "refund");
  const prior = settlementPlan(visitRow({ capture_status: "", amount_cents: 4900 }));
  assert.equal(prior.action, "refund");
  assert.equal(prior.amountCents, 4900);
  assert.equal(settlementPlan(visitRow({ capture_status: "", amount_cents: 1000 })).action, "needs_review");
});

test("capture and void Stripe calls reuse their idempotency keys", async () => {
  const calls = [];
  const env = { STRIPE_SECRET_KEY: "sk_test_example" };
  const fetchImpl = async (url, init) => {
    calls.push({ url, init });
    if (String(url).endsWith("/capture")) {
      return new Response(JSON.stringify({ id: "pi_abc12345", status: "succeeded", latest_charge: "ch_abc12345" }), { status: 200 });
    }
    return new Response(JSON.stringify({ id: "pi_abc12345", status: "canceled" }), { status: 200 });
  };
  await captureStripePayment({
    paymentIntent: "pi_abc12345",
    requestId: REQ,
    idempotencyKey: visitCaptureKey(REQ),
    env,
    fetchImpl,
  });
  await captureStripePayment({
    paymentIntent: "pi_abc12345",
    requestId: REQ,
    idempotencyKey: visitCaptureKey(REQ),
    env,
    fetchImpl,
  });
  await cancelStripeAuthorization({
    paymentIntent: "pi_abc12345",
    requestId: REQ,
    idempotencyKey: visitVoidKey(REQ),
    env,
    fetchImpl,
  });
  assert.equal(calls[0].init.headers["Idempotency-Key"], calls[1].init.headers["Idempotency-Key"]);
  assert.equal(calls[2].init.headers["Idempotency-Key"], visitVoidKey(REQ));
  assert.match(calls[2].init.body, /cancellation_reason=requested_by_customer/);
  await assert.rejects(
    () => captureStripePayment({
      paymentIntent: "pi_abc12345",
      requestId: REQ,
      idempotencyKey: "visit-capture-other",
      env,
      fetchImpl,
    }),
    (err) => err.code === "bad_idempotency_key",
  );
});

test("an unpaid manual checkout is an authorization and a paid one is a charge", () => {
  const authorized = planStripeEvent({
    type: "checkout.session.completed",
    data: {
      object: {
        mode: "payment",
        payment_status: "unpaid",
        amount_total: 7500,
        currency: "usd",
        customer: "cus_abc",
        customer_details: { email: "patient@example.com" },
        metadata: { ispry_capture: "manual", ispry_plan: "visit", condition: "UTI" },
      },
    },
  });
  assert.match(authorized.title, /AUTHORIZED/);
  assert.doesNotMatch(authorized.title, /PAID/);
  assert.equal(authorized.patientMail.stage, "authorized");
  assert.equal(sessionIsAuthorizationHold({
    payment_status: "unpaid",
    metadata: { ispry_capture: "manual", condition: "UTI" },
  }), true);
  assert.doesNotMatch(JSON.stringify(authorized), /UTI/);
  const copy = patientPaymentCopy({ plan: "visit", amount: "$75.00 USD", stage: "authorized" });
  assert.match(copy.subject, /authorized/);
  assert.match(copy.text, /charges that amount only after your physician accepts/);
  assert.match(copy.text, /full refund of the iSpry visit fee as soon as the request is found ineligible/);
  assert.doesNotMatch(copy.text, PHI);

  const paid = planStripeEvent({
    type: "checkout.session.completed",
    data: { object: { mode: "payment", payment_status: "paid", amount_total: 7500, currency: "usd", customer_details: { email: "patient@example.com" } } },
  });
  assert.match(paid.title, /PAID/);
  assert.equal(paid.patientMail.stage, "paid");
});

test("authorization expiry mail is one count and is not sent again after a failure releases it", async () => {
  const copy = expiryAlertCopy(2);
  assert.match(copy.text, /2 visit authorizations expire within 24 hours/);
  assert.doesNotMatch(`${copy.subject}\n${copy.text}`, PHI);
  const released = [];
  const failed = await runExpiryAlerts({
    rows: [{ id: REQ }, { id: "33333333-3333-4333-8333-333333333333" }],
    claim: async () => true,
    notify: async () => ({ sent: false, reason: "http_502" }),
    release: async (rows) => { released.push(...rows); },
  });
  assert.equal(failed.alerted, 0);
  assert.equal(released.length, 2);
  const sent = [];
  const ok = await runExpiryAlerts({
    rows: [{ id: REQ }],
    claim: async () => true,
    notify: async (msg) => { sent.push(msg); return { sent: true }; },
  });
  assert.equal(ok.alerted, 1);
  assert.equal(sent.length, 1);
  const none = await runExpiryAlerts({
    rows: [{ id: REQ }],
    claim: async () => false,
    notify: async () => { throw new Error("should not send"); },
  });
  assert.equal(none.alerted, 0);
});

test("the physician can accept a visit and a patient cannot", async () => {
  const h = harness(visitRow());
  const denied = await call({
    method: "POST",
    body: { id: REQ, decision: "accepted" },
    sessionUser: async () => ({ id: ACTOR, email: "patient@example.com", role: "" }),
  }, { env: { PHYSICIAN_EMAILS: "physician@example.com" } });
  assert.equal(denied.status, 403);
  const accepted = await call({
    method: "POST",
    body: { id: REQ, decision: "accepted" },
    sessionUser: async () => ({ id: ACTOR, email: "physician@example.com", role: "" }),
    accept: (id, actor, deps) => settleAccepted(id, actor, deps),
    settleDeps: h.deps,
  }, { env: { PHYSICIAN_EMAILS: "physician@example.com" } });
  assert.equal(accepted.status, 200);
  assert.equal(accepted.body.action, "captured");
  assert.equal(accepted.body.capture_status, "captured");
  assert.doesNotMatch(JSON.stringify(accepted.body), PHI);
});

function call(req, deps) {
  const headers = { origin: "https://ispry.ai", authorization: `Bearer ${"a".repeat(30)}`, ...(req.headers || {}) };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    handleReview({ url: "/api/review", method: req.method, body: req.body, headers }, res, { ...deps, sessionUser: req.sessionUser, accept: req.accept, settleDeps: req.settleDeps });
  });
}

test("a capture retry does not mark the request reviewed, and a finished intake is captured", async () => {
  const order = [];
  const retried = await captureThenFinish({
    id: "11111111-1111-4111-8111-111111111111",
    status: "reviewed",
    patient_email: "patient@example.com",
    akute_patient_id: "pat_1",
  }, {
    captureVisit: async () => { order.push("capture"); return { retry: true, action: "capture_failed" }; },
    finish: async () => { order.push("finish"); return { ok: true }; },
  });
  assert.equal(retried.retry, true);
  assert.deepEqual(order, ["capture"]);

  const done = await captureThenFinish({
    id: "11111111-1111-4111-8111-111111111111",
    status: "queued",
    patient_email: "patient@example.com",
    akute_patient_id: "pat_1",
  }, {
    captureVisit: async () => { order.push("capture"); return { retry: false, action: "captured" }; },
    finish: async () => { order.push("finish"); return { ok: true, reviewed: true }; },
  });
  assert.equal(done.capture, "captured");
  assert.deepEqual(order, ["capture", "capture", "finish"]);

  let looked = "";
  await findByTaskId("task_abc123", {
    env: { SUPABASE_SERVICE_ROLE_KEY: "service-role-test", SUPABASE_URL: "https://example.supabase.co" },
    fetchImpl: async (url) => {
      looked = String(url);
      return new Response("[]", { status: 200 });
    },
  });
  assert.match(looked, /status=in\.\(queued,awaiting_payment,reviewed\)/);

  let captured = 0;
  const prepaid = await captureIfAlreadyReviewed({ email: "patient@example.com", patientId: "pat_1" }, {
    findWaiting: async () => null,
    findEarly: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    captureVisit: async () => { captured += 1; return { matched: 1, action: "captured" }; },
  });
  assert.equal(prepaid.action, "captured");
  assert.equal(captured, 1);
  const openIntake = await captureIfAlreadyReviewed({ email: "patient@example.com", patientId: "pat_1" }, {
    findWaiting: async () => ({ id: "44444444-4444-4444-8444-444444444444" }),
    findEarly: async () => ({ id: "11111111-1111-4111-8111-111111111111" }),
    captureVisit: async () => { captured += 1; return { matched: 1, action: "captured" }; },
  });
  assert.equal(openIntake.matched, 0);
  assert.equal(openIntake.waiting, true);
  assert.equal(captured, 1);
  const waiting = await captureIfAlreadyReviewed({ email: "patient@example.com", patientId: "pat_1" }, {
    findWaiting: async () => null,
    findEarly: async () => null,
    captureVisit: async () => { captured += 1; return { matched: 1 }; },
  });
  assert.equal(waiting.matched, 0);
  assert.equal(captured, 1);
});

test("public pages say the card is authorized and keep the ineligible refund sentence", async () => {
  const root = path.join(import.meta.dirname, "..", "public");
  for (const name of ["index.html", "pricing.html", "terms.html", "good-faith-estimate.html"]) {
    const html = await readFile(path.join(root, name), "utf8");
    assert.match(html, /authorized for \$75/, name);
    assert.match(html, /charges it only after your physician accepts|charges that \$75 only after your physician accepts/, name);
    assert.match(html, /full refund of the iSpry visit fee as soon as the request is found ineligible/, name);
  }
  const sql = await readFile(path.join(import.meta.dirname, "..", "supabase/migrations/20261128210000_ispry_visit_authorization.sql"), "utf8");
  assert.match(sql, /capture_status/);
  assert.match(sql, /ispry_ops_events/);
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.ispry_ops_events from public, anon, authenticated/);
  assert.doesNotMatch(sql, /create policy/i);
  assert.doesNotMatch(sql, /email|symptom|diagnosis/i);
});
