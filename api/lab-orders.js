// Physician lab orders.
// POST { request_id, panel_id, partner? } sends one curated panel to Akute.
// GET lists panels and recent orders without the patient email.
// The same physician check as /api/review: PHYSICIAN_EMAILS, or
// app_metadata.role of physician or admin. Patients cannot call it.

import { originAllowed, rateLimit } from "./_lib/guard.js";
import { sessionUser } from "./_lib/session.js";
import { alertRouteFailure } from "./_lib/alert.js";
import { isPhysician } from "./_lib/refund.js";
import {
  createLabOrder,
  labCheck,
  listLabOrders,
  publicPanels,
} from "./_lib/lab-orders.js";

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

function requestIdFrom(url) {
  const match = String(url || "").match(/[?&]request_id=([0-9a-f-]{36})/i);
  return match ? match[1] : "";
}

export async function handleLabOrders(req, res, deps = {}) {
  if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "GET or POST only" });
  const env = deps.env || process.env;

  if (req.method === "GET" && String(req.url || "").includes("check=1")) {
    return json(res, 200, labCheck(env));
  }
  if (!originAllowed(req)) return json(res, 403, { error: "forbidden_origin" });

  const rl = await rateLimit(req, {
    name: "lab-orders",
    limit: req.method === "POST" ? 20 : 30,
    windowMs: 10 * 60_000,
  });
  if (!rl.ok) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    return json(res, 429, { error: "Please wait a few minutes and try again." });
  }

  try {
    const user = await (deps.sessionUser || sessionUser)(req);
    if (!user) return json(res, 401, { error: "signed_out" });
    if (!isPhysician(user, env)) return json(res, 403, { error: "forbidden" });

    if (req.method === "GET") {
      const listed = await (deps.listOrders ? deps.listOrders() : listLabOrders({
        env,
        fetchImpl: deps.fetchImpl,
        requestId: requestIdFrom(req.url),
      }));
      if (listed?.reason === "bad_request") return json(res, 400, { error: "bad_request" });
      if (!listed || listed.reason) return json(res, 503, { error: "store_unavailable" });
      return json(res, 200, {
        ok: true,
        panels: publicPanels(env),
        partners: [...new Set(publicPanels(env).flatMap((panel) => panel.partners))],
        orders: listed.orders || [],
      });
    }

    let body = req.body;
    if (typeof body === "string") {
      try { body = JSON.parse(body); } catch { body = null; }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) return json(res, 400, { error: "bad_request" });
    const result = await (deps.create || createLabOrder)(body, user, {
      env,
      fetchImpl: deps.fetchImpl,
      loadVisit: deps.loadVisit,
      findOpen: deps.findOpen,
      insertOrder: deps.insertOrder,
      updateOrder: deps.updateOrder,
      placeOrder: deps.placeOrder,
      findPatient: deps.findPatient,
      now: deps.now,
    });
    const payload = { ok: Boolean(result.ok), error: result.error || undefined };
    if (result.order) payload.order = result.order;
    if (result.duplicate) payload.duplicate = true;
    if (!result.error) delete payload.error;
    return json(res, result.status || (result.ok ? 200 : 502), payload);
  } catch (e) {
    console.error("lab-orders");
    await alertRouteFailure(req, { route: "lab-orders", error: e, status: 500 });
    return json(res, 500, { error: "lab_order_failed" });
  }
}

export default function handler(req, res) {
  return handleLabOrders(req, res);
}
