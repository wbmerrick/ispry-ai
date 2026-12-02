// Signed-in HSA/FSA receipt. GET lists the caller's paid visit and membership
// charges. GET ?id= returns a printable HTML receipt for one of those charges.
// The id has to belong to a Stripe customer with the session email. Stripe
// descriptions and metadata are not copied onto the page.

import { originAllowed, rateLimit } from "./_lib/guard.js";
import { sessionUser } from "./_lib/session.js";
import { normalizeEmail, safeCustomerId } from "./_lib/membership.js";
import {
  chargeOwnedBy,
  formatReceiptDate,
  itemsFromStripe,
  receiptDocument,
} from "./_lib/receipt.js";

const STRIPE_API = "https://api.stripe.com/v1";
const RECEIPT_ID = /^(?:in|ch)_[A-Za-z0-9]{8,80}$/;

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

function html(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", 'attachment; filename="ispry-receipt.html"');
  res.end(body);
}

async function stripeGet(path, params, opts) {
  const key = String((opts.env || process.env).STRIPE_SECRET_KEY || "").trim();
  if (!key) return { ok: false, reason: "not_configured" };
  const qs = params ? `?${new URLSearchParams(params)}` : "";
  try {
    const r = await (opts.fetchImpl || fetch)(`${STRIPE_API}${path}${qs}`, {
      headers: { Authorization: `Bearer ${key}` },
    });
    const data = await r.json().catch(() => null);
    if (!r.ok) return { ok: false, reason: `http_${r.status}` };
    return { ok: true, data };
  } catch {
    return { ok: false, reason: "unreachable" };
  }
}

async function customersFor(email, opts) {
  const found = await stripeGet("/customers", { email, limit: "5" }, opts);
  if (!found.ok) return found;
  const customers = (found.data?.data || []).filter((customer) => normalizeEmail(customer?.email) === email && safeCustomerId(customer?.id));
  return { ok: true, customers };
}

async function listItems(email, opts) {
  const found = await customersFor(email, opts);
  if (!found.ok) return found;
  const invoices = [];
  const charges = [];
  for (const customer of found.customers) {
    const inv = await stripeGet("/invoices", { customer: customer.id, status: "paid", limit: "24" }, opts);
    if (!inv.ok) return inv;
    invoices.push(...(inv.data?.data || []));
    const ch = await stripeGet("/charges", { customer: customer.id, limit: "24" }, opts);
    if (!ch.ok) return ch;
    charges.push(...(ch.data?.data || []));
  }
  return { ok: true, items: itemsFromStripe({ customers: found.customers, invoices, charges, email }) };
}

async function oneItem(email, id, opts) {
  const found = await customersFor(email, opts);
  if (!found.ok) return found;
  const path = id.startsWith("in_") ? `/invoices/${id}` : `/charges/${id}`;
  const got = await stripeGet(path, null, opts);
  if (!got.ok) return got.reason === "http_404" ? { ok: false, reason: "not_found" } : got;
  const obj = got.data || {};
  if (!chargeOwnedBy(found.customers, obj.customer, email)) return { ok: false, reason: "not_found" };
  const items = itemsFromStripe({
    customers: found.customers,
    invoices: id.startsWith("in_") ? [obj] : [],
    charges: id.startsWith("ch_") ? [obj] : [],
    email,
  });
  const item = items.find((row) => row.id === id);
  if (!item) return { ok: false, reason: "not_found" };
  return { ok: true, item };
}

export async function handleReceipt(req, res, deps = {}) {
  if (req.method !== "GET") return json(res, 405, { error: "GET only" });
  if (!originAllowed(req)) return json(res, 403, { error: "forbidden_origin" });
  const rl = await rateLimit(req, { name: "receipt", limit: 30, windowMs: 60_000 });
  if (!rl.ok) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    return json(res, 429, { error: "Please wait a few minutes and try again." });
  }
  const env = deps.env || process.env;
  if (!String(env.STRIPE_SECRET_KEY || "").trim()) return json(res, 503, { error: "not_configured" });
  const user = await (deps.sessionUser || sessionUser)(req);
  if (!user) return json(res, 401, { error: "signed_out" });

  const id = (String(req.url || "").match(/[?&]id=((?:in|ch)_[A-Za-z0-9]{8,80})(?:&|$)/) || [])[1] || "";
  const opts = { env, fetchImpl: deps.fetchImpl };
  if (!id) {
    const listed = await listItems(user.email, opts);
    if (!listed.ok) {
      const code = listed.reason === "not_configured" ? 503 : 502;
      return json(res, code, { error: listed.reason === "not_configured" ? "not_configured" : "Receipts aren't available right now." });
    }
    return json(res, 200, { ok: true, receipts: listed.items });
  }
  if (!RECEIPT_ID.test(id)) return json(res, 404, { error: "not_found" });
  const one = await oneItem(user.email, id, opts);
  if (!one.ok) {
    if (one.reason === "not_found") return json(res, 404, { error: "not_found" });
    const code = one.reason === "not_configured" ? 503 : 502;
    return json(res, code, { error: one.reason === "not_configured" ? "not_configured" : "Receipts aren't available right now." });
  }
  const doc = receiptDocument({
    ...one.item,
    created: undefined,
    date: one.item.date || formatReceiptDate(one.item.created),
    email: user.email,
    env,
  });
  if (!doc) return json(res, 404, { error: "not_found" });
  return html(res, 200, doc);
}

export default function handler(req, res) {
  return handleReceipt(req, res);
}
