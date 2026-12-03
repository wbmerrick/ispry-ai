// $75 visit Checkout with a manual capture (authorize, then capture).
// Membership stays on the Payment Link. The visit Payment Link remains
// available only when STRIPE_VISIT_USE_PAYMENT_LINK is on.
// Stripe calls use an Idempotency-Key derived from the request id.
// Error messages from Stripe are not returned: they can contain an email.

import { safeStripeUrl } from "./guard.js";
import { normalizeEmail } from "./membership.js";
import { supabaseConfig } from "../auth-config.js";
import { alertRouteFailure } from "./alert.js";

export const VISIT_PRICE_CENTS = 7500;
export const AUTH_HOLD_MS = 7 * 24 * 60 * 60 * 1000;
export const EXPIRY_ALERT_MS = 24 * 60 * 60 * 1000;
export const VISIT_SITE = "https://ispry.ai";

const STRIPE_API = "https://api.stripe.com/v1";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PRICE_RE = /^price_[A-Za-z0-9]{1,80}$/;
const PI_RE = /^pi_[A-Za-z0-9_]{1,200}$/;
const PATIENT_RE = /^[A-Za-z0-9_-]{1,200}$/;

export function safeRequestUuid(id) {
  const s = String(id || "");
  return UUID_RE.test(s) ? s : "";
}

export function safePriceId(raw) {
  const s = String(raw || "").trim();
  return PRICE_RE.test(s) ? s : "";
}

export function visitUsesPaymentLink(env = process.env) {
  const flag = String(env?.STRIPE_VISIT_USE_PAYMENT_LINK || "").trim().toLowerCase();
  return flag === "1" || flag === "true" || flag === "yes";
}

export function visitCheckoutKey(requestId) {
  const id = safeRequestUuid(requestId);
  return id ? `visit-checkout-${id}` : "";
}

export function visitCaptureKey(requestId) {
  const id = safeRequestUuid(requestId);
  return id ? `visit-capture-${id}` : "";
}

export function visitVoidKey(requestId) {
  const id = safeRequestUuid(requestId);
  return id ? `visit-void-${id}` : "";
}

/** Manual-capture Checkout: the card is held, not charged, until we capture. */
export function sessionIsAuthorizationHold(session) {
  if (!session || session.payment_status === "paid") return false;
  if (session.metadata?.ispry_capture === "manual") return true;
  return session.payment_status === "unpaid" && session.metadata?.ispry_plan === "visit";
}

export function visitCaptureFields(session, nowMs = Date.now()) {
  const when = new Date(nowMs).toISOString();
  if (sessionIsAuthorizationHold(session)) {
    return {
      capture_status: "authorized",
      authorized_at: when,
      capture_expires_at: new Date(nowMs + AUTH_HOLD_MS).toISOString(),
    };
  }
  return { capture_status: "captured", captured_at: when };
}

/**
 * Form body for a $75 Checkout Session. Ignores any clinical field.
 * Card only: manual capture is not supported on other payment methods.
 */
export function buildVisitCheckoutBody({ requestId, email, patientId, priceId } = {}) {
  const id = safeRequestUuid(requestId);
  const mail = normalizeEmail(email);
  if (!id || !mail) return null;
  const body = new URLSearchParams();
  body.set("mode", "payment");
  body.set("success_url", `${VISIT_SITE}/?welcome=1`);
  body.set("cancel_url", `${VISIT_SITE}/`);
  body.set("customer_email", mail);
  const patient = PATIENT_RE.test(String(patientId || "")) ? String(patientId) : "";
  if (patient) body.set("client_reference_id", patient);
  body.set("metadata[ispry_request_id]", id);
  body.set("metadata[ispry_plan]", "visit");
  body.set("metadata[ispry_capture]", "manual");
  body.set("payment_method_types[0]", "card");
  body.set("payment_intent_data[capture_method]", "manual");
  body.set("payment_intent_data[metadata][ispry_request_id]", id);
  body.set("payment_intent_data[metadata][ispry_plan]", "visit");
  body.set("payment_intent_data[metadata][ispry_capture]", "manual");
  const price = safePriceId(priceId);
  if (price) {
    body.set("line_items[0][price]", price);
  } else {
    body.set("line_items[0][price_data][currency]", "usd");
    body.set("line_items[0][price_data][unit_amount]", String(VISIT_PRICE_CENTS));
    body.set("line_items[0][price_data][product_data][name]", "iSpry one-time visit");
  }
  body.set("line_items[0][quantity]", "1");
  return body;
}

function stripeErrorCode(data, status) {
  const code = String(data?.error?.code || "");
  return /^[a-z0-9_]{1,80}$/.test(code) ? code : `stripe_${status}`;
}

function chargeIdOf(data) {
  const value = data?.latest_charge || data?.charges?.data?.[0]?.id || "";
  const s = typeof value === "string" ? value : value?.id || "";
  return /^ch_[A-Za-z0-9_]{1,200}$/.test(s) ? s : "";
}

async function stripeCall(path, { method = "POST", body, idempotencyKey, env, fetchImpl }) {
  const key = String((env || process.env).STRIPE_SECRET_KEY || "").trim();
  if (!key) {
    const err = new Error("stripe_not_configured");
    err.code = "stripe_not_configured";
    throw err;
  }
  const headers = { Authorization: `Bearer ${key}` };
  if (method !== "GET") headers["Content-Type"] = "application/x-www-form-urlencoded";
  if (idempotencyKey) headers["Idempotency-Key"] = idempotencyKey;
  const fetchFn = fetchImpl || fetch;
  let response;
  try {
    response = await fetchFn(`${STRIPE_API}${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : body,
    });
  } catch {
    const err = new Error("stripe_unreachable");
    err.code = "stripe_unreachable";
    throw err;
  }
  const data = await response.json().catch(() => ({}));
  return { ok: response.ok, status: response.status, data };
}

async function readPaymentIntent(paymentIntent, env, fetchImpl) {
  const id = PI_RE.test(String(paymentIntent || "")) ? String(paymentIntent) : "";
  if (!id) return null;
  try {
    const got = await stripeCall(`/payment_intents/${id}`, { method: "GET", env, fetchImpl });
    return got.ok ? got.data : null;
  } catch {
    return null;
  }
}

const SCHEMA_CODES = new Set(["42703", "PGRST204", "PGRST205", "42P01", "23514"]);

/** PostgREST said a capture column, the new decision check, or the table is missing. */
export function responseSchemaMissing(result) {
  const code = String(result?.data?.code || result?.code || "");
  if (SCHEMA_CODES.has(code) && code !== "23514") return true;
  if (result?.status === 404) return true;
  const message = String(result?.data?.message || "");
  if (/could not find the .+ column|could not find the table|column .+ does not exist|schema cache/i.test(message)) return true;
  if (code === "23514" && /capture_status|decision_check/.test(message)) return true;
  return false;
}

function safeReason(raw) {
  const s = String(raw || "session_failed").trim().toLowerCase();
  return /^[a-z0-9_]{1,80}$/.test(s) ? s : "session_failed";
}

/** Immediate-capture Payment Link, with the chart id when it is a safe token. */
export function visitPaymentLinkUrl({ patientId, email, env = process.env } = {}) {
  const base = safeStripeUrl(env.STRIPE_VISIT_URL || "") || "";
  if (!base) return "";
  try {
    const u = new URL(base);
    if (PATIENT_RE.test(String(patientId || ""))) u.searchParams.set("client_reference_id", String(patientId));
    const mail = normalizeEmail(email);
    if (mail) u.searchParams.set("prefilled_email", mail);
    return u.href;
  } catch {
    return "";
  }
}

/**
 * True when capture_status can be selected. A missing service role does not
 * block authorization. A missing column or table does.
 */
export async function captureSchemaReady({ env = process.env, fetchImpl } = {}) {
  const key = String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
  if (!key) return { ready: true, skipped: "not_configured" };
  const base = (env.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const response = await (fetchImpl || fetch)(
      `${base}/rest/v1/ispry_requests?select=capture_status&limit=1`,
      { headers: { apikey: key, Authorization: `Bearer ${key}`, Accept: "application/json" } },
    );
    const data = await response.json().catch(() => null);
    if (response.ok) return { ready: true };
    if (responseSchemaMissing({ status: response.status, data })) return { ready: false, reason: "schema_missing" };
    if (response.status >= 500) return { ready: true, skipped: "store_unavailable" };
    return { ready: false, reason: "schema_missing" };
  } catch {
    return { ready: true, skipped: "unreachable" };
  }
}

/**
 * Authorize when Stripe and the capture columns are ready.
 * Any failure falls back to STRIPE_VISIT_URL so the patient can still pay.
 * The alert is one email per error code per 15 minutes, with no patient detail.
 */
export async function openVisitCheckout(args = {}) {
  const env = args.env || process.env;
  const fail = async (reason) => {
    const code = safeReason(reason);
    console.error("visit checkout fallback", code);
    const notify = args.alert || ((error) => alertRouteFailure(args.req, {
      route: "visit-checkout",
      error,
      status: 502,
    }, args.alertDeps));
    try {
      await notify(Object.assign(new Error(code), { code }));
    } catch {
      /* the patient link still returns */
    }
    const url = visitPaymentLinkUrl({ ...args, env });
    if (!url) return { url: "", mode: "unavailable", reason: code, fallback: false };
    return { url, mode: "payment_link", reason: code, fallback: true };
  };

  if (visitUsesPaymentLink(env)) {
    const url = visitPaymentLinkUrl({ ...args, env });
    return url
      ? { url, mode: "payment_link", fallback: false }
      : { url: "", mode: "unavailable", reason: "payment_link_missing", fallback: false };
  }

  try {
    const schema = args.storeReady ? await args.storeReady() : await captureSchemaReady({ env, fetchImpl: args.fetchImpl });
    if (schema && schema.ready === false) return fail(schema.reason || "schema_missing");
    const created = await createVisitCheckoutSession({ ...args, env });
    if (created.url) return { url: created.url, mode: "authorize", fallback: false };
    return fail(created.reason || "session_failed");
  } catch {
    return fail("session_failed");
  }
}

export async function createVisitCheckoutSession({ requestId, email, patientId, env, fetchImpl } = {}) {
  const idem = visitCheckoutKey(requestId);
  const priceId = safePriceId((env || process.env).STRIPE_VISIT_PRICE_ID);
  const body = buildVisitCheckoutBody({ requestId, email, patientId, priceId });
  if (!idem || !body) return { url: "", reason: "bad_request" };
  let got;
  try {
    got = await stripeCall("/checkout/sessions", {
      body: body.toString(),
      idempotencyKey: idem,
      env,
      fetchImpl,
    });
  } catch (e) {
    return { url: "", reason: e?.code || "stripe_error" };
  }
  if (!got.ok) return { url: "", reason: stripeErrorCode(got.data, got.status) };
  const url = safeStripeUrl(got.data?.url) || "";
  if (!url) return { url: "", reason: "bad_session_url" };
  return { url, id: typeof got.data?.id === "string" ? got.data.id : "" };
}

export async function captureStripePayment({ paymentIntent, requestId, idempotencyKey, env, fetchImpl } = {}) {
  const id = PI_RE.test(String(paymentIntent || "")) ? String(paymentIntent) : "";
  const idem = String(idempotencyKey || "");
  if (!id) {
    const err = new Error("bad_payment_intent");
    err.code = "bad_payment_intent";
    throw err;
  }
  if (!idem || idem !== visitCaptureKey(requestId)) {
    const err = new Error("bad_idempotency_key");
    err.code = "bad_idempotency_key";
    throw err;
  }
  const got = await stripeCall(`/payment_intents/${id}/capture`, {
    body: "",
    idempotencyKey: idem,
    env,
    fetchImpl,
  });
  if (got.ok && got.data?.status === "succeeded") {
    return { id, status: "succeeded", charge: chargeIdOf(got.data) };
  }
  const code = stripeErrorCode(got.data, got.status);
  if (code === "payment_intent_unexpected_state") {
    const current = await readPaymentIntent(id, env, fetchImpl);
    if (current?.status === "succeeded") {
      return { id, status: "succeeded", charge: chargeIdOf(current), alreadyCaptured: true };
    }
  }
  const err = new Error(code);
  err.code = code;
  throw err;
}

export async function cancelStripeAuthorization({ paymentIntent, requestId, idempotencyKey, env, fetchImpl } = {}) {
  const id = PI_RE.test(String(paymentIntent || "")) ? String(paymentIntent) : "";
  const idem = String(idempotencyKey || "");
  if (!id) {
    const err = new Error("bad_payment_intent");
    err.code = "bad_payment_intent";
    throw err;
  }
  if (!idem || idem !== visitVoidKey(requestId)) {
    const err = new Error("bad_idempotency_key");
    err.code = "bad_idempotency_key";
    throw err;
  }
  const body = new URLSearchParams();
  body.set("cancellation_reason", "requested_by_customer");
  const got = await stripeCall(`/payment_intents/${id}/cancel`, {
    body: body.toString(),
    idempotencyKey: idem,
    env,
    fetchImpl,
  });
  if (got.ok && (got.data?.status === "canceled" || got.data?.status === "cancelled")) {
    return { id, status: "canceled" };
  }
  const code = stripeErrorCode(got.data, got.status);
  if (code === "payment_intent_unexpected_state") {
    const current = await readPaymentIntent(id, env, fetchImpl);
    if (current?.status === "succeeded") return { id, status: "succeeded", alreadyCaptured: true, charge: chargeIdOf(current) };
    if (current?.status === "canceled" || current?.status === "cancelled") {
      return { id, status: "canceled", alreadyCanceled: true };
    }
  }
  const err = new Error(code);
  err.code = code;
  throw err;
}
