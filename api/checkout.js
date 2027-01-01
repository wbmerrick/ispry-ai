// iSpry.ai — public membership checkout + self-service portal links (Stripe).
// Stripe bills the $125/month membership. This route returns only public URLs;
// it never accepts patient data. STRIPE_CHECKOUT_URL / STRIPE_PORTAL_URL may
// override the defaults but must stay on Stripe-hosted domains.

import { originAllowed, rateLimit, safeStripeUrl } from "./_lib/guard.js";
import { alertRouteFailure } from "./_lib/alert.js";
import { VISIT_PRICE_CENTS, visitUsesPaymentLink } from "./_lib/visit-checkout.js";

export const DEFAULT_CHECKOUT = "https://buy.stripe.com/9B65kF3CQ7P65PR51X7Zu05";
export const DEFAULT_PORTAL = "https://billing.stripe.com/p/login/28EfZjb5i0mEa679id7Zu00";

export function checkoutUrl() {
  return safeStripeUrl(process.env.STRIPE_CHECKOUT_URL || "") || DEFAULT_CHECKOUT;
}
export function portalUrl() {
  return safeStripeUrl(process.env.STRIPE_PORTAL_URL || "") || DEFAULT_PORTAL;
}
/** One-time $75 Payment Link. Used only when STRIPE_VISIT_USE_PAYMENT_LINK is on. */
export function visitUrl(env = process.env) {
  return safeStripeUrl(env.STRIPE_VISIT_URL || "") || "";
}

/**
 * authorize: Checkout Session, capture_method=manual (the default).
 * payment_link: the old immediate-capture Payment Link.
 * unconfigured: neither a secret key nor a flagged Payment Link is available.
 */
export function visitCheckoutMode(env = process.env) {
  if (visitUsesPaymentLink(env)) return visitUrl(env) ? "payment_link" : "unconfigured";
  if (String(env.STRIPE_SECRET_KEY || "").trim()) return "authorize";
  return "unconfigured";
}

/** Public visit URL. Empty unless the Payment Link fallback flag is on. */
export function publicVisitUrl(env = process.env) {
  return visitCheckoutMode(env) === "payment_link" ? visitUrl(env) : "";
}

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

/** Public Stripe links only. No patient data. */
export function checkoutPayload(env = process.env) {
  const mode = visitCheckoutMode(env);
  const visit = publicVisitUrl(env);
  return {
    configured: true,
    processor: "stripe",
    signup_url: safeStripeUrl(env.STRIPE_CHECKOUT_URL || "") || DEFAULT_CHECKOUT,
    portal_url: safeStripeUrl(env.STRIPE_PORTAL_URL || "") || DEFAULT_PORTAL,
    visit_mode: mode,
    visit_url: visit || null,
    visit_price_usd: VISIT_PRICE_CENTS / 100,
  };
}

export default async function handler(req, res) {
  try {
    if (req.method !== "GET") return json(res, 405, { error: "GET only" });
    if (!originAllowed(req)) return json(res, 403, { error: "forbidden_origin" });
    const limit = await rateLimit(req, { name: "checkout", limit: 60, windowMs: 60_000 });
    if (!limit.ok) return json(res, 429, { error: "rate" });
    return json(res, 200, checkoutPayload());
  } catch (e) {
    console.error("checkout:", e?.name || "Error");
    await alertRouteFailure(req, { route: "checkout", error: e, status: 500 });
    return json(res, 500, { error: "unavailable" });
  }
}
