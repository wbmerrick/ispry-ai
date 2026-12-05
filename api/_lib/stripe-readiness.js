// Stripe readiness probe for the physician. Answers two open questions without
// moving money: does the restricted key have the permissions the webhook,
// visit capture and ineligible refunds need, and is the live membership price
// really $125 a month.
//
// Every write probe targets an id that cannot exist (update or expire on a
// made-up id), so a permitted key gets 404 and a missing permission gets 403.
// Nothing is created, captured, refunded or changed. The result is permission
// names, a key mode, price ids and dollar amounts. It never returns the key.

import { VISIT_PRICE_CENTS as VISIT_FEE_CENTS } from "./visit-checkout.js";

const STRIPE_API = "https://api.stripe.com/v1";
const PROBE_TIMEOUT_MS = 5000;

/** The live membership price (created at $100; the site now charges $125). */
export const MEMBERSHIP_PRICE_ID_DEFAULT = "price_1UjQt4PVEdwiKcT6o6TO3f8A";
export const MEMBERSHIP_PRICE_CENTS = 12500;

const PRICE_RE = /^price_[A-Za-z0-9]{1,80}$/;
const PROBE_ID = "ispry_readiness_probe";

/** Permission probes. Keep write probes on ids that cannot exist. */
export const PERMISSION_PROBES = [
  { name: "customers_read", method: "GET", path: "/customers?limit=1", need: "Customers: Read (member status fallback)" },
  { name: "subscriptions_read", method: "GET", path: "/subscriptions?limit=1&status=all", need: "Subscriptions: Read (member status fallback)" },
  { name: "customers_write", method: "POST", path: `/customers/cus_${PROBE_ID}`, need: "Customers: Write (webhook stores the chart id)" },
  { name: "subscriptions_write", method: "POST", path: `/subscriptions/sub_${PROBE_ID}`, need: "Subscriptions: Write (webhook stores the chart id)" },
  { name: "checkout_sessions_write", method: "POST", path: `/checkout/sessions/cs_${PROBE_ID}/expire`, need: "Checkout Sessions: Write ($75 visit authorization)" },
  { name: "payment_intents_write", method: "POST", path: `/payment_intents/pi_${PROBE_ID}/cancel`, need: "PaymentIntents: Write (capture or release the $75 hold)" },
  { name: "refunds_write", method: "POST", path: `/refunds/re_${PROBE_ID}`, need: "Refunds: Write (ineligible visit refunds)" },
];

/** Live or test, from the key prefix only. The key itself never leaves this file. */
export function keyMode(key) {
  const k = String(key || "").trim();
  if (/^(sk|rk)_live_/.test(k)) return "live";
  if (/^(sk|rk)_test_/.test(k)) return "test";
  return k ? "unknown" : "missing";
}

export function keyKind(key) {
  const k = String(key || "").trim();
  if (k.startsWith("rk_")) return "restricted";
  if (k.startsWith("sk_")) return "secret";
  return k ? "unknown" : "missing";
}

/**
 * Map a Stripe HTTP status to a permission verdict.
 * 2xx/400/404: the key reached the endpoint, so the permission is there.
 * 403: Stripe refused the permission. 401: the key itself is bad.
 */
export function verdictFor(status) {
  if (status === 401) return "invalid_key";
  if (status === 403) return "missing";
  if ((status >= 200 && status < 300) || status === 400 || status === 404) return "ok";
  return "unknown";
}

function safePriceId(raw) {
  const id = String(raw || "").trim();
  return PRICE_RE.test(id) ? id : "";
}

async function stripeCall(key, method, path, fetchImpl) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), PROBE_TIMEOUT_MS) : null;
  try {
    const r = await fetchImpl(`${STRIPE_API}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${key}`,
        Accept: "application/json",
        ...(method === "POST" ? { "Content-Type": "application/x-www-form-urlencoded" } : {}),
      },
      ...(method === "POST" ? { body: "" } : {}),
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    let body = null;
    if (r.ok) {
      try { body = await r.json(); } catch { body = null; }
    }
    return { status: r.status, body };
  } catch {
    return { status: 0, body: null };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * Check one price. expect: { cents, recurring: "month" | null }.
 * status: ok | wrong_amount | wrong_interval | inactive | not_found | no_permission | unknown
 */
export function judgePrice(id, call, expect) {
  const out = { id, status: "unknown", amount_usd: null, interval: null, active: null };
  if (call.status === 404) return { ...out, status: "not_found" };
  if (call.status === 403) return { ...out, status: "no_permission" };
  if (call.status < 200 || call.status >= 300 || !call.body) return out;
  const p = call.body;
  const cents = Number(p.unit_amount);
  out.amount_usd = Number.isFinite(cents) ? cents / 100 : null;
  out.interval = p.recurring?.interval ? String(p.recurring.interval) : null;
  out.active = p.active === true;
  if (!out.active) out.status = "inactive";
  else if (cents !== expect.cents) out.status = "wrong_amount";
  else if ((expect.recurring || null) !== out.interval) out.status = "wrong_interval";
  else out.status = "ok";
  return out;
}

/**
 * Run every probe. Returns a PHI-free summary for /api/ops?check=stripe.
 * opts: { env, fetchImpl }
 */
export async function checkStripeReadiness(opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || fetch;
  const key = String(env.STRIPE_SECRET_KEY || "").trim();
  const base = {
    key_configured: Boolean(key),
    key_mode: keyMode(key),
    key_kind: keyKind(key),
    webhook_secret_configured: Boolean(String(env.STRIPE_WEBHOOK_SECRET || "").trim()),
  };
  if (!key) {
    return { ...base, ready: false, permissions: [], membership_price: null, visit_price: null };
  }

  const permissions = await Promise.all(
    PERMISSION_PROBES.map(async (probe) => {
      const call = await stripeCall(key, probe.method, probe.path, fetchImpl);
      return { name: probe.name, need: probe.need, status: verdictFor(call.status) };
    }),
  );

  const membershipId = safePriceId(env.STRIPE_MEMBERSHIP_PRICE_ID) || MEMBERSHIP_PRICE_ID_DEFAULT;
  const membershipCall = await stripeCall(key, "GET", `/prices/${membershipId}`, fetchImpl);
  const membership_price = judgePrice(membershipId, membershipCall, { cents: MEMBERSHIP_PRICE_CENTS, recurring: "month" });

  // The visit checkout uses inline price_data at VISIT_FEE_CENTS unless a price id is set.
  const visitId = safePriceId(env.STRIPE_VISIT_PRICE_ID);
  let visit_price = { id: null, status: "inline", amount_usd: VISIT_FEE_CENTS / 100, interval: null, active: true };
  if (visitId) {
    const visitCall = await stripeCall(key, "GET", `/prices/${visitId}`, fetchImpl);
    visit_price = judgePrice(visitId, visitCall, { cents: VISIT_FEE_CENTS, recurring: null });
  }

  const permsOk = permissions.every((p) => p.status === "ok");
  const pricesOk = membership_price.status === "ok" && (visit_price.status === "ok" || visit_price.status === "inline");
  return {
    ...base,
    ready: permsOk && pricesOk && base.webhook_secret_configured && base.key_mode === "live",
    permissions,
    membership_price,
    visit_price,
  };
}
