// PHI-free practice counts for a confirmed physician or admin.
// GET /api/ops?days=7|30|90. The body is counts, minute numbers, and dates.
// It does not return names, emails, or clinical text.
// GET /api/ops?check=stripe probes the Stripe key's permissions and the live
// prices without moving money (see _lib/stripe-readiness.js).
// GET /api/ops?check=lab_codes searches Akute's lab catalog for the curated
// panels so the physician can pick AKUTE_LAB_PANELS (see _lib/lab-codes.js).

import { originAllowed, rateLimit } from "./_lib/guard.js";
import { sessionUser } from "./_lib/session.js";
import { alertRouteFailure } from "./_lib/alert.js";
import { isPhysician } from "./_lib/refund.js";
import { loadOpsSummary, summaryIsPublic, windowDays } from "./_lib/ops-metrics.js";
import { checkStripeReadiness } from "./_lib/stripe-readiness.js";
import { findLabCodes } from "./_lib/lab-codes.js";

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

function daysFrom(url) {
  const match = String(url || "").match(/[?&]days=(7|30|90)(?:&|$)/);
  return windowDays(match ? match[1] : 30);
}

export async function handleOps(req, res, deps = {}) {
  if (req.method !== "GET") return json(res, 405, { error: "GET only" });
  if (!originAllowed(req)) return json(res, 403, { error: "forbidden_origin" });

  const rl = await rateLimit(req, { name: "ops", limit: 30, windowMs: 10 * 60_000 });
  if (!rl.ok) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    return json(res, 429, { error: "Please wait a few minutes and try again." });
  }

  try {
    const user = await (deps.sessionUser || sessionUser)(req);
    if (!user) return json(res, 401, { error: "signed_out" });
    if (!isPhysician(user, deps.env || process.env)) return json(res, 403, { error: "forbidden" });

    if (/[?&]check=stripe(?:&|$)/.test(String(req.url || ""))) {
      const stripe = await (deps.stripeCheck || checkStripeReadiness)({ env: deps.env, fetchImpl: deps.fetchImpl });
      return json(res, 200, { ok: true, stripe });
    }

    if (/[?&]check=lab_codes(?:&|$)/.test(String(req.url || ""))) {
      const performer = new URL(String(req.url || "/"), "https://ispry.ai").searchParams.get("performer") || "";
      const labs = await (deps.labCodes || findLabCodes)({ env: deps.env, fetchImpl: deps.fetchImpl, performer });
      return json(res, 200, { ok: true, labs });
    }

    const loaded = await (deps.load || loadOpsSummary)({
      now: deps.now,
      days: daysFrom(req.url),
      env: deps.env,
      fetchImpl: deps.fetchImpl,
    });
    if (!loaded?.ok || !loaded.summary || !summaryIsPublic(loaded.summary)) {
      return json(res, 503, { error: "store_unavailable" });
    }
    return json(res, 200, { ok: true, ...loaded.summary });
  } catch (e) {
    console.error("ops:", String(e?.message || e).slice(0, 200));
    await alertRouteFailure(req, { route: "ops", error: e, status: 500 });
    return json(res, 500, { error: "ops_failed" });
  }
}

export default function handler(req, res) {
  return handleOps(req, res);
}
