// Itemized receipts for a signed-in patient's own Stripe charges.
// Stripe's line text and metadata are never copied. The service line is a
// fixed phrase. Tax ID and NPI are printed only when the env vars match an
// ID shape, so a person's name cannot land on the receipt by accident.

import { normalizeEmail, safeCustomerId } from "./membership.js";

const INVOICE_ID = /^in_[A-Za-z0-9]{8,80}$/;
const CHARGE_ID = /^ch_[A-Za-z0-9]{8,80}$/;
const TAX_ID = /^\d{2}-?\d{7}$/;
const NPI = /^\d{10}$/;

export const SERVICE_DESCRIPTION = "Telehealth medical visit";

export function practiceIds(env = process.env) {
  const tax = String(env?.PRACTICE_TAX_ID || "").trim();
  const npi = String(env?.PRACTICE_NPI || "").trim();
  return {
    taxId: TAX_ID.test(tax) ? tax : "",
    npi: NPI.test(npi) ? npi : "",
  };
}

export function formatUsd(cents) {
  const n = Number(cents);
  if (!Number.isInteger(n) || n < 1 || n > 100000) return "";
  return `$${(n / 100).toFixed(2)}`;
}

export function formatReceiptDate(unix) {
  const n = Number(unix);
  if (!Number.isFinite(n) || n <= 0) return "";
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Chicago",
    year: "numeric",
    month: "long",
    day: "numeric",
  }).format(d);
}

export function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
  }[c]));
}

function customerIdOf(value) {
  if (typeof value === "string") return safeCustomerId(value);
  return safeCustomerId(value?.id);
}

function presentItem(row) {
  const amount = formatUsd(row.amount_cents);
  const date = formatReceiptDate(row.created);
  if (!amount || !date) return null;
  return {
    id: row.id,
    date,
    amount,
    amount_cents: row.amount_cents,
    description: SERVICE_DESCRIPTION,
    kind: row.kind === "membership" ? "membership" : "visit",
  };
}

/**
 * Paid invoices and one-time charges for customers whose email matches the
 * signed-in account. A charge that belongs to an invoice is not listed twice.
 * Descriptions, metadata, and drug names on the Stripe objects are dropped.
 */
export function itemsFromStripe({ customers, invoices, charges, email }) {
  const account = normalizeEmail(email);
  const allowed = new Set();
  for (const customer of customers || []) {
    if (normalizeEmail(customer?.email) === account) {
      const id = safeCustomerId(customer?.id);
      if (id) allowed.add(id);
    }
  }
  if (!allowed.size) return [];
  const raw = [];
  for (const inv of invoices || []) {
    if (!allowed.has(customerIdOf(inv?.customer))) continue;
    if (inv?.status !== "paid") continue;
    if (!INVOICE_ID.test(String(inv?.id || ""))) continue;
    const cents = Number(inv.amount_paid);
    if (!Number.isInteger(cents) || cents < 1) continue;
    const membership = Boolean(inv.subscription) || String(inv.billing_reason || "").startsWith("subscription");
    raw.push({
      id: String(inv.id),
      created: Number(inv.created) || 0,
      amount_cents: cents,
      kind: membership ? "membership" : "visit",
    });
  }
  for (const charge of charges || []) {
    if (!allowed.has(customerIdOf(charge?.customer))) continue;
    if (charge?.paid !== true && charge?.status !== "succeeded") continue;
    if (charge?.captured === false) continue;
    if (charge?.refunded === true) continue;
    if (charge?.invoice) continue;
    if (!CHARGE_ID.test(String(charge?.id || ""))) continue;
    const refunded = Number(charge.amount_refunded) || 0;
    const cents = Number(charge.amount) - refunded;
    if (!Number.isInteger(cents) || cents < 1) continue;
    raw.push({
      id: String(charge.id),
      created: Number(charge.created) || 0,
      amount_cents: cents,
      kind: "visit",
    });
  }
  raw.sort((a, b) => b.created - a.created);
  return raw.slice(0, 24).map(presentItem).filter(Boolean);
}

export function receiptDocument(fields) {
  const amount = formatUsd(fields?.amount_cents);
  const date = fields?.date || formatReceiptDate(fields?.created);
  const id = String(fields?.id || "");
  if (!amount || !date || (!INVOICE_ID.test(id) && !CHARGE_ID.test(id))) return "";
  const ids = practiceIds(fields?.env);
  const kind = fields?.kind === "membership" ? "Membership" : "One-time visit";
  const email = normalizeEmail(fields?.email);
  const taxLine = ids.taxId ? `<p><b>Tax ID</b> ${escapeHtml(ids.taxId)}</p>` : "";
  const npiLine = ids.npi ? `<p><b>NPI</b> ${escapeHtml(ids.npi)}</p>` : "";
  const billed = email ? `<p><b>Billed to</b> ${escapeHtml(email)}</p>` : "";
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>iSpry receipt</title>
<style>
  body{font:16px/1.5 Georgia,serif;color:#1a1a1a;margin:40px;max-width:640px}
  h1{font-size:28px;margin:0 0 4px}
  p{margin:8px 0}
  .note{margin-top:28px;font-size:14px;color:#333}
  @media print{.no-print{display:none}}
</style>
</head>
<body>
  <p class="no-print">To save a PDF, use your browser's print dialog.</p>
  <h1>iSpry</h1>
  <p>Itemized receipt</p>
  <p><b>Service</b> ${SERVICE_DESCRIPTION}</p>
  <p><b>Charge</b> ${kind}</p>
  <p><b>Amount</b> ${amount}</p>
  <p><b>Date</b> ${escapeHtml(date)}</p>
  ${billed}
  <p><b>Reference</b> ${escapeHtml(id)}</p>
  ${taxLine}
  ${npiLine}
  <p class="note">Whether this charge is eligible for an HSA or FSA depends on your plan. iSpry does not decide eligibility.</p>
  <p class="note">This receipt does not include a diagnosis, a medication name, or visit notes. Questions: call or text (731) 415-0724.</p>
</body>
</html>`;
}

/** True when the charge's customer is one of the account's own Stripe customers. */
export function chargeOwnedBy(customers, customerId, email) {
  const account = normalizeEmail(email);
  const id = safeCustomerId(typeof customerId === "string" ? customerId : customerId?.id);
  if (!account || !id) return false;
  return (customers || []).some((customer) => safeCustomerId(customer?.id) === id && normalizeEmail(customer?.email) === account);
}
