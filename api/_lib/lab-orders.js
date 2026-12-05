// Physician-initiated lab orders through Akute.
// POST /v1/orders is documented at
// https://help.akutehealth.com/article/196-ordering-labs-via-api
// The physician picks a curated panel. Procedure codes, the lab account, and
// any ICD-10 codes come from server config, never from the request body.
// Result values, interpretations, and panel names are not emailed. Resend
// has no BAA.

import { supabaseConfig } from "../auth-config.js";
import { akute, findPatientByEmail } from "./akute.js";
import { LOGIN_URL, PORTAL_URL, patientEmail } from "./care-status.js";

export const LAB_PANELS = [
  { id: "cmp", label: "CMP" },
  { id: "lipid", label: "Lipid panel" },
  { id: "a1c", label: "A1c" },
  { id: "tsh", label: "TSH" },
  { id: "cbc", label: "CBC" },
];

export const LAB_PARTNERS = ["quest", "labcorp", "testing"];
const PANEL_IDS = new Set(LAB_PANELS.map((panel) => panel.id));
const BILLING = new Set(["third_party", "patient", "client"]);
const STATUSES = new Set(["submitting", "pending", "ordered", "confirmed", "failed", "results_available", "cancelled"]);
const OPEN_STATUSES = ["submitting", "pending", "ordered", "confirmed", "results_available"];
const RESULT_STATUSES = new Set(["preliminary", "final", "amended", "corrected", "appended", "partial"]);
const CANCELLED = new Set(["cancelled", "canceled", "entered-in-error"]);
const CONFIRMED = new Set(["confirmed", "accepted", "succeeded", "success", "ordered", "completed", "complete"]);
const FAILED = new Set(["failed", "error", "rejected", "denied"]);
const PENDING = new Set(["requested", "pending", "processing", "submitted", "queued"]);
const RANK = { failed: 0, cancelled: 0, submitting: 1, pending: 2, ordered: 3, confirmed: 4, results_available: 5 };
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ID_80 = /^[A-Za-z0-9_-]{1,80}$/;
const ID_200 = /^[A-Za-z0-9_-]{1,200}$/;
const ICD10 = /^[A-Z][0-9][0-9A-Z](?:\.[0-9A-Z]{1,4})?$/;
const DISPLAY = /^[A-Za-z0-9][A-Za-z0-9 .,&/+()'’-]{0,159}$/;
const SYSTEM = /^urn:[A-Za-z0-9:._-]{1,120}$/;
const CODE = /^[A-Za-z0-9._-]{1,32}$/;
const ACCOUNT = /^[A-Za-z0-9-]{1,40}$/;
const COLS = "id,request_id,patient_email,akute_patient_id,panel_id,lab_partner,billing_type,status,akute_order_id,akute_request_id,akute_report_id,results_email_at,created_at,updated_at";

const PHI_IN_MAIL = /\b(cmp|cbc|lipid|a1c|hba1c|tsh|glucose|hemoglobin|creatinine|semaglutide|tirzepatide|abnormal|critical)\b/i;

function safeVisitId(id) {
  const s = String(id || "");
  return UUID_RE.test(s) ? s : "";
}

function safeLabId(raw) {
  const s = String(raw || "");
  return ID_80.test(s) ? s : "";
}

function safePatientId(raw) {
  const s = String(raw || "");
  return ID_200.test(s) ? s : "";
}

function panelIdOf(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return PANEL_IDS.has(s) ? s : "";
}

function statusToken(raw) {
  return String(raw || "").trim().toLowerCase().replace(/[\s_]+/g, "-");
}

export function procedureOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const system = String(raw.system || "");
  const code = String(raw.code || "");
  const display = String(raw.display || "");
  if (!SYSTEM.test(system) || !CODE.test(code) || !DISPLAY.test(display)) return null;
  return { system, code, display };
}

function proceduresOf(raw) {
  const list = Array.isArray(raw) ? raw : [];
  if (!list.length || list.length > 12) return [];
  const procedures = list.map(procedureOf);
  if (procedures.some((item) => !item)) return [];
  return procedures;
}

function readDiagnoses(raw) {
  if (raw == null || (typeof raw === "string" && !raw.trim()) || (Array.isArray(raw) && !raw.length)) {
    return { diagnoses: [] };
  }
  const parts = (Array.isArray(raw) ? raw : String(raw).split(/[,\s]+/))
    .map((item) => String(item || "").trim().toUpperCase())
    .filter(Boolean);
  if (!parts.length || parts.length > 8) return { error: "diagnosis_invalid" };
  const diagnoses = parts.filter((code) => ICD10.test(code));
  if (diagnoses.length !== parts.length) return { error: "diagnosis_invalid" };
  return { diagnoses };
}

function readBilling(raw) {
  const s = String(raw || "").trim().toLowerCase();
  if (!s) return { billing: "patient" };
  if (!BILLING.has(s)) return { error: "billing_invalid" };
  return { billing: s };
}

function partnerFrom(id, raw, orderingUserId) {
  if (!raw || typeof raw !== "object") return null;
  const performerId = safeLabId(raw.performer_organization_id || raw.performerId);
  const account = String(raw.account_number || raw.account || "").trim();
  if (!performerId || !ACCOUNT.test(account) || !safeLabId(orderingUserId)) return null;
  const source = raw.panels && typeof raw.panels === "object" ? raw.panels : {};
  const panels = {};
  for (const panel of LAB_PANELS) {
    const procedures = proceduresOf(source[panel.id]);
    if (procedures.length) panels[panel.id] = procedures;
  }
  return { id, performerId, account, orderingUserId: safeLabId(orderingUserId), panels };
}

/** Curated panels plus the lab account from env. Request JSON is ignored here. */
export function readLabConfig(env = process.env) {
  const orderingUserId = safeLabId(env?.AKUTE_USER_ID);
  const parsed = parseConfigJson(env?.AKUTE_LAB_CONFIG);
  const billing = readBilling(parsed?.billing_type ?? env?.AKUTE_LAB_BILLING);
  const diagnoses = readDiagnoses(parsed?.diagnoses ?? env?.AKUTE_LAB_DIAGNOSES);
  const partners = [];
  if (parsed?.partners && typeof parsed.partners === "object") {
    for (const id of LAB_PARTNERS) {
      const partner = partnerFrom(id, parsed.partners[id], orderingUserId);
      if (partner) partners.push(partner);
    }
  } else {
    const id = String(env?.AKUTE_LAB_PARTNER || "").trim().toLowerCase();
    if (LAB_PARTNERS.includes(id)) {
      const panels = parseConfigJson(env?.AKUTE_LAB_PANELS);
      const partner = partnerFrom(id, {
        performer_organization_id: env?.AKUTE_LAB_PERFORMER_ID,
        account_number: env?.AKUTE_LAB_ACCOUNT,
        panels: panels && !Array.isArray(panels) ? panels : {},
      }, orderingUserId);
      if (partner) partners.push(partner);
    }
  }
  return {
    billing: billing.billing || "",
    billingError: billing.error || "",
    diagnoses: diagnoses.diagnoses || [],
    diagnosisError: diagnoses.error || "",
    partners,
  };
}

function parseConfigJson(raw) {
  if (!raw || typeof raw !== "string") return raw && typeof raw === "object" ? raw : null;
  try {
    const data = JSON.parse(raw);
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

export function labOrdersReady(env = process.env) {
  const cfg = readLabConfig(env);
  if (cfg.billingError || cfg.diagnosisError) return false;
  if (!String(env?.AKUTE_API_KEY || "").trim() || !safeLabId(env?.AKUTE_USER_ID)) return false;
  return cfg.partners.some((partner) => Object.keys(partner.panels).length > 0);
}

export function choosePartner(config, requested) {
  const want = String(requested || "").trim().toLowerCase();
  if (want && !LAB_PARTNERS.includes(want)) return { error: "unknown_partner" };
  const partners = config?.partners || [];
  if (want) {
    const partner = partners.find((item) => item.id === want);
    return partner ? { partner } : { error: "partner_unconfigured" };
  }
  if (partners.length === 1) return { partner: partners[0] };
  if (!partners.length) return { error: "lab_unconfigured" };
  return { error: "partner_required" };
}

/**
 * Body for Akute POST /v1/orders. delivery_option is always electronic.
 * Procedure objects are the ones Akute's article says to save from GET /procedures.
 */
export function buildLabOrderBody({ patientId, panelId, partner, billing, diagnoses }) {
  const procedures = partner?.panels?.[panelId];
  if (!Array.isArray(procedures) || !procedures.length) return { error: "panel_unconfigured" };
  if (!safePatientId(patientId)) return { error: "patient_unlinked" };
  if (!safeLabId(partner.orderingUserId)) return { error: "ordering_user_missing" };
  if (!safeLabId(partner.performerId)) return { error: "performer_missing" };
  if (!ACCOUNT.test(partner.account || "")) return { error: "account_missing" };
  if (!BILLING.has(billing)) return { error: "billing_invalid" };
  const body = {
    patient_id: patientId,
    procedures: procedures.map((item) => ({ system: item.system, code: item.code, display: item.display })),
    billing_type: billing,
    delivery_option: "electronic",
    ordering_user_id: partner.orderingUserId,
    performer_organization_id: partner.performerId,
    account_number: partner.account,
  };
  if (Array.isArray(diagnoses) && diagnoses.length) body.diagnoses = diagnoses.slice();
  return { body };
}

export function publicPanels(env = process.env) {
  const cfg = readLabConfig(env);
  return LAB_PANELS.map((panel) => ({
    id: panel.id,
    label: panel.label,
    partners: cfg.partners.filter((partner) => (partner.panels[panel.id] || []).length > 0).map((partner) => partner.id),
  }));
}

export function publicLabOrder(row) {
  const id = safeVisitId(row?.id);
  const requestId = safeVisitId(row?.request_id);
  const panelId = panelIdOf(row?.panel_id);
  if (!id || !requestId || !panelId) return null;
  const partner = LAB_PARTNERS.includes(row?.lab_partner) ? row.lab_partner : "";
  const status = STATUSES.has(row?.status) ? row.status : "";
  return {
    id,
    request_id: requestId,
    panel_id: panelId,
    partner,
    status,
    akute_order_id: safeLabId(row?.akute_order_id) || null,
    akute_request_id: safeLabId(row?.akute_request_id) || null,
    created_at: typeof row?.created_at === "string" ? row.created_at : null,
  };
}

export function normalizeAkuteOrder(data) {
  const src = data && typeof data === "object" ? data : {};
  const inner = src.data && typeof src.data === "object" ? src.data : {};
  const id = safeLabId(src.id || inner.id);
  const requestId = safeLabId(src.request_id || inner.request_id);
  if (id) return { status: "ordered", akute_order_id: id, akute_request_id: requestId || null };
  if (requestId) return { status: "pending", akute_order_id: null, akute_request_id: requestId };
  return { error: "akute_rejected" };
}

/** Fixed portal notice. Panel names and result values are not arguments. */
export function labResultCopy() {
  return {
    subject: "iSpry: a message is waiting in your portal",
    text: [
      "A message is waiting in your portal.",
      `Open the patient portal: ${PORTAL_URL}`,
      `Or sign in to My care: ${LOGIN_URL}`,
      "This email does not include lab values, a panel name, or a diagnosis.",
      "iSpry is not for emergencies. Call 911, or call or text 988 if you are in crisis.",
      "Questions: call or text (731) 415-0724.",
    ].join("\n\n"),
  };
}

export function labMailIsSafe(copy) {
  const blob = `${copy?.subject || ""}\n${copy?.text || ""}`;
  if (!/a message is waiting in your portal/i.test(blob)) return false;
  if (PHI_IN_MAIL.test(blob)) return false;
  if (/@/.test(blob)) return false;
  if (/\b\d{2,3}(?:\.\d+)?\s*(?:mg\/dl|mmol|ng\/ml)\b/i.test(blob)) return false;
  return true;
}

export async function sendLabResultEmail(to, copy, opts = {}) {
  const env = opts.env || process.env;
  if (!labMailIsSafe(copy)) return { sent: false, reason: "unsafe_copy" };
  const email = patientEmail(to);
  if (!email) return { sent: false, reason: "bad_email" };
  const key = String(env.RESEND_API_KEY || "").trim();
  if (!key) return { sent: false, reason: "not_configured" };
  const from = env.NOTIFY_FROM || "iSpry <onboarding@resend.dev>";
  const headers = {
    Authorization: `Bearer ${key}`,
    "Content-Type": "application/json",
  };
  const idem = String(opts.idempotencyKey || "").replace(/[^\w.:/-]/g, "").slice(0, 256);
  if (idem) headers["Idempotency-Key"] = idem;
  try {
    const r = await (opts.fetchImpl || fetch)("https://api.resend.com/emails", {
      method: "POST",
      headers,
      body: JSON.stringify({
        from,
        to: [email],
        subject: copy.subject.slice(0, 200),
        text: copy.text.slice(0, 4000),
      }),
    });
    if (!r.ok) return { sent: false, reason: `http_${r.status}` };
    return { sent: true };
  } catch {
    return { sent: false, reason: "error" };
  }
}

function classifyLab(event) {
  const data = event?.data && typeof event.data === "object" ? event.data : {};
  const parts = [event?.resource_type, event?.resource, event?.resourceType, event?.type, event?.event, data.resourceType]
    .map((value) => String(value || "").toLowerCase());
  const joined = parts.join(" ");
  if (!joined.trim()) return "";
  if (joined.includes("diagnostic") && joined.includes("report")) return "report";
  if (joined.includes("order") && joined.includes("request")) return "request";
  if (/\borders?\b/.test(joined)) return "order";
  return "";
}

function eventSources(event) {
  const data = event?.data && typeof event.data === "object" && !Array.isArray(event.data) ? event.data : {};
  const nested = data.resource && typeof data.resource === "object" && !Array.isArray(data.resource) ? data.resource : {};
  return [data, nested, event];
}

function pickId(sources, keys, patient = false) {
  const check = patient ? safePatientId : safeLabId;
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of keys) {
      const id = check(source[key]);
      if (id) return id;
    }
  }
  return "";
}

function pickStatus(sources) {
  for (const source of sources) {
    if (!source || typeof source !== "object") continue;
    for (const key of ["status", "request_status", "order_status"]) {
      const token = statusToken(source[key]);
      if (token && /^[a-z-]{1,40}$/.test(token)) return token;
    }
  }
  return "";
}

/**
 * Lab webhook plan. Ids and a status kind only.
 * Interpretation, values, and free-text errors are dropped.
 */
export function planLabEvent(event) {
  if (!event || typeof event !== "object") return { ignore: "not_lab" };
  const kind = classifyLab(event);
  if (!kind) return { ignore: "not_lab" };
  const action = String(event.event_type || event.action || "").toLowerCase();
  if (/delete|destroy/.test(action)) return { ignore: "not_lab" };
  const sources = eventSources(event);
  const patientId = pickId(sources, ["patient_id", "patientId"], true);
  const orderId = pickId(sources, ["order_id", "orderId", "service_request_id"]);
  const requestId = pickId(sources, ["request_id", "order_request_id"]);
  const reportId = kind === "report" ? pickId(sources, ["id", "diagnostic_report_id"]) : "";
  const ownId = pickId(sources, ["id"]);
  const status = pickStatus(sources);

  if (kind === "report") {
    if (RESULT_STATUSES.has(status)) {
      return { kind: "results", outcome: "results_available", patientId, orderId, requestId, reportId };
    }
    if (CANCELLED.has(status)) {
      return { kind: "results", outcome: "cancelled", patientId, orderId, requestId, reportId };
    }
    return { ignore: "report_status_unknown" };
  }

  const resolvedOrder = orderId || (kind === "order" ? ownId : "");
  const resolvedRequest = requestId || (kind === "request" ? ownId : "");
  let next = "";
  if (kind === "order" && !status) next = "ordered";
  else if (CONFIRMED.has(status)) next = kind === "order" ? "ordered" : "confirmed";
  else if (FAILED.has(status) || CANCELLED.has(status)) next = CANCELLED.has(status) ? "cancelled" : "failed";
  else if (PENDING.has(status)) next = "pending";
  else return { ignore: "order_status_unknown" };
  return {
    kind: "order_status",
    status: next,
    patientId,
    orderId: resolvedOrder,
    requestId: resolvedRequest,
  };
}

export function nextLabStatus(current, incoming) {
  if (!STATUSES.has(incoming)) return current;
  if (incoming === "failed" || incoming === "cancelled") {
    if (current === "results_available") return current;
    return incoming;
  }
  if ((RANK[current] || 0) > (RANK[incoming] || 0)) return current;
  return incoming;
}

function serviceKey(env) {
  return String(env?.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

function supabaseUrl(env) {
  const raw = String(env?.SUPABASE_URL || "").trim().replace(/\/$/, "");
  if (/^https:\/\/[a-z0-9-]+\.supabase\.co$/i.test(raw)) return raw;
  return supabaseConfig().url;
}

async function rest(path, { method = "GET", body, prefer, env, fetchImpl } = {}) {
  const key = serviceKey(env || process.env);
  if (!key) return { ok: false, status: 0, reason: "not_configured", data: null };
  const headers = {
    apikey: key,
    Authorization: `Bearer ${key}`,
    Accept: "application/json",
    "Content-Type": "application/json",
  };
  if (prefer) headers.Prefer = prefer;
  try {
    const r = await (fetchImpl || fetch)(`${supabaseUrl(env)}/rest/v1/${path}`, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const text = await r.text();
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = null; }
    if (r.status >= 500) return { ok: false, status: r.status, reason: "http", retry: true, data };
    const missing = r.status === 404 || String(data?.code || "") === "PGRST205";
    if (!r.ok) return { ok: false, status: r.status, reason: missing ? "missing" : "http", data };
    return { ok: true, status: r.status, data };
  } catch {
    return { ok: false, status: 0, reason: "unreachable", retry: true, data: null };
  }
}

function rowFrom(raw) {
  if (!raw || typeof raw !== "object") return null;
  const id = safeVisitId(raw.id);
  const requestId = safeVisitId(raw.request_id);
  if (!id || !requestId) return null;
  return {
    id,
    request_id: requestId,
    patient_email: patientEmail(raw.patient_email),
    akute_patient_id: safePatientId(raw.akute_patient_id),
    panel_id: panelIdOf(raw.panel_id),
    lab_partner: LAB_PARTNERS.includes(raw.lab_partner) ? raw.lab_partner : "",
    billing_type: BILLING.has(raw.billing_type) ? raw.billing_type : "",
    status: STATUSES.has(raw.status) ? raw.status : "",
    akute_order_id: safeLabId(raw.akute_order_id),
    akute_request_id: safeLabId(raw.akute_request_id),
    akute_report_id: safeLabId(raw.akute_report_id),
    results_email_at: raw.results_email_at || "",
    created_at: raw.created_at || "",
    updated_at: raw.updated_at || "",
  };
}

function first(data) {
  if (Array.isArray(data)) return rowFrom(data[0]);
  return rowFrom(data);
}

async function loadVisit(id, opts) {
  if (opts.loadVisit) return opts.loadVisit(id);
  const requestId = safeVisitId(id);
  if (!requestId) return { row: null };
  const got = await rest(
    `ispry_requests?id=eq.${requestId}&select=id,email,akute_patient_id,decision&limit=1`,
    { method: "GET", env: opts.env, fetchImpl: opts.fetchImpl },
  );
  if (!got.ok) return { row: null, retry: Boolean(got.retry), missing: got.reason === "not_configured" || got.reason === "missing" };
  const raw = Array.isArray(got.data) ? got.data[0] : null;
  if (!raw) return { row: null };
  const decision = raw.decision === "ineligible" ? "ineligible" : "";
  return {
    row: {
      id: safeVisitId(raw.id),
      email: patientEmail(raw.email),
      akute_patient_id: safePatientId(raw.akute_patient_id),
      decision,
    },
  };
}

async function findOpenOrder(query, opts) {
  if (opts.findOpen) return opts.findOpen(query);
  const requestId = safeVisitId(query.requestId);
  const panelId = panelIdOf(query.panelId);
  const partner = LAB_PARTNERS.includes(query.partner) ? query.partner : "";
  if (!requestId || !panelId || !partner) return { row: null };
  const got = await rest(
    `ispry_lab_orders?request_id=eq.${requestId}&panel_id=eq.${panelId}&lab_partner=eq.${partner}&status=in.(${OPEN_STATUSES.join(",")})&select=${COLS}&order=created_at.desc&limit=1`,
    { method: "GET", env: opts.env, fetchImpl: opts.fetchImpl },
  );
  if (!got.ok) return { row: null, retry: Boolean(got.retry), missing: got.reason === "not_configured" || got.reason === "missing" };
  return { row: first(got.data) };
}

function compactRow(row) {
  const out = {};
  for (const [key, value] of Object.entries(row)) {
    if (value !== undefined && value !== null && value !== "") out[key] = value;
  }
  return out;
}

async function insertOrder(row, opts) {
  if (opts.insertOrder) return opts.insertOrder(row);
  const got = await rest("ispry_lab_orders", {
    method: "POST",
    body: compactRow(row),
    prefer: "return=representation",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (got.status === 409) return { conflict: true };
  if (!got.ok) return { row: null, retry: Boolean(got.retry), missing: got.reason === "missing" || got.reason === "not_configured" };
  return { row: first(got.data) };
}

async function updateOrder(id, patch, opts) {
  if (opts.updateOrder) return opts.updateOrder(id, patch);
  const orderId = safeVisitId(id);
  if (!orderId) return { row: null };
  const got = await rest(`ispry_lab_orders?id=eq.${orderId}`, {
    method: "PATCH",
    body: patch,
    prefer: "return=representation",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (!got.ok) return { row: null, retry: Boolean(got.retry) };
  return { row: first(got.data) };
}

async function defaultPlace(payload) {
  return akute("/orders", { method: "POST", body: JSON.stringify(payload) });
}

export async function createLabOrder(input, user, opts = {}) {
  const env = opts.env || process.env;
  const requestId = safeVisitId(input?.requestId || input?.request_id || input?.id);
  const panelId = panelIdOf(input?.panelId || input?.panel_id);
  if (!requestId || !panelId) return { status: 400, error: "bad_request" };
  if (!safeVisitId(user?.id)) return { status: 401, error: "signed_out" };
  if (!String(env.AKUTE_API_KEY || "").trim()) return { status: 503, error: "not_configured" };

  const cfg = readLabConfig(env);
  if (cfg.billingError || cfg.diagnosisError) return { status: 503, error: cfg.billingError || cfg.diagnosisError };
  const chosen = choosePartner(cfg, input?.partner);
  if (chosen.error === "unknown_partner" || chosen.error === "partner_required") {
    return { status: 400, error: chosen.error };
  }
  if (chosen.error) return { status: 503, error: chosen.error };
  if (!(chosen.partner.panels[panelId] || []).length) return { status: 503, error: "panel_unconfigured" };

  const visit = await loadVisit(requestId, { ...opts, env });
  if (visit?.missing) return { status: 503, error: "not_configured" };
  if (visit?.retry) return { status: 503, error: "store_unavailable" };
  if (!visit?.row?.id) return { status: 404, error: "request_not_found" };
  if (visit.row.decision === "ineligible") return { status: 409, error: "request_ineligible" };

  const email = patientEmail(visit.row.email);
  if (!email) return { status: 409, error: "patient_unlinked" };
  let patientId = safePatientId(visit.row.akute_patient_id);
  if (!patientId) {
    try {
      const find = opts.findPatient || findPatientByEmail;
      patientId = safePatientId(await find(email));
    } catch {
      return { status: 502, error: "akute_rejected" };
    }
  }
  if (!patientId) return { status: 409, error: "patient_unlinked" };

  const nowMs = opts.now || Date.now();
  const open = await findOpenOrder({ requestId, panelId, partner: chosen.partner.id }, { ...opts, env });
  if (open?.missing) return { status: 503, error: "not_configured" };
  if (open?.retry) return { status: 503, error: "store_unavailable" };
  // A submitting row may already have been accepted by Akute. Never place a second order for it.
  if (open?.row?.status === "submitting") return { status: 409, error: "in_progress" };
  if (open?.row) {
    const order = publicLabOrder(open.row);
    return order ? { status: 200, ok: true, duplicate: true, order } : { status: 503, error: "store_unavailable" };
  }

  const now = new Date(nowMs).toISOString();
  const inserted = await insertOrder({
    request_id: requestId,
    patient_email: email,
    akute_patient_id: patientId,
    panel_id: panelId,
    lab_partner: chosen.partner.id,
    billing_type: cfg.billing,
    status: "submitting",
    ordered_by: safeVisitId(user.id),
    created_at: now,
    updated_at: now,
  }, { ...opts, env });
  if (inserted?.conflict) return { status: 409, error: "in_progress" };
  if (inserted?.missing) return { status: 503, error: "not_configured" };
  if (!inserted?.row) return { status: 503, error: "store_unavailable" };

  const built = buildLabOrderBody({
    patientId,
    panelId,
    partner: chosen.partner,
    billing: cfg.billing,
    diagnoses: cfg.diagnoses,
  });
  if (built.error) {
    await updateOrder(inserted.row.id, { status: "failed", updated_at: now }, { ...opts, env });
    return { status: 503, error: built.error };
  }

  let placed;
  try {
    const place = opts.placeOrder || defaultPlace;
    placed = normalizeAkuteOrder(await place(built.body));
  } catch {
    await updateOrder(inserted.row.id, { status: "failed", updated_at: new Date().toISOString() }, { ...opts, env });
    return { status: 502, error: "akute_rejected" };
  }
  if (placed.error) {
    await updateOrder(inserted.row.id, { status: "failed", updated_at: new Date().toISOString() }, { ...opts, env });
    return { status: 502, error: "akute_rejected" };
  }

  const saved = await updateOrder(inserted.row.id, {
    status: placed.status,
    akute_order_id: placed.akute_order_id,
    akute_request_id: placed.akute_request_id,
    updated_at: new Date().toISOString(),
  }, { ...opts, env });
  if (!saved?.row) return { status: 503, error: "order_unconfirmed" };
  const order = publicLabOrder({ ...inserted.row, ...saved.row, created_at: inserted.row.created_at || now });
  return order ? { status: 200, ok: true, order } : { status: 503, error: "store_unavailable" };
}

export async function listLabOrders(opts = {}) {
  if (opts.listOrders) return opts.listOrders();
  const env = opts.env || process.env;
  const requestId = safeVisitId(opts.requestId);
  if (opts.requestId && !requestId) return { orders: [], reason: "bad_request" };
  const filter = requestId ? `&request_id=eq.${requestId}` : "";
  const got = await rest(
    `ispry_lab_orders?select=${COLS}${filter}&order=created_at.desc&limit=30`,
    { method: "GET", env, fetchImpl: opts.fetchImpl },
  );
  if (!got.ok) return { orders: [], reason: got.reason === "not_configured" || got.reason === "missing" ? "not_configured" : "store_unavailable" };
  const rows = Array.isArray(got.data) ? got.data : [];
  return { orders: rows.map((row) => publicLabOrder(rowFrom(row))).filter(Boolean) };
}

async function findLabOrderForEvent(plan, opts) {
  if (opts.findOrder) {
    const row = await opts.findOrder(plan);
    return { row: row || null };
  }
  const env = opts.env;
  const fetchImpl = opts.fetchImpl;
  const lookup = async (filter) => {
    const got = await rest(
      `ispry_lab_orders?${filter}&select=${COLS}&limit=2`,
      { method: "GET", env, fetchImpl },
    );
    if (!got.ok) return { retry: Boolean(got.retry), missing: got.reason === "missing" || got.reason === "not_configured", rows: [] };
    const rows = (Array.isArray(got.data) ? got.data : []).map(rowFrom).filter(Boolean);
    return { rows };
  };
  if (plan.orderId) {
    const found = await lookup(`akute_order_id=eq.${encodeURIComponent(plan.orderId)}`);
    if (found.retry || found.missing) return found;
    if (found.rows[0]) return { row: found.rows[0] };
  }
  if (plan.requestId) {
    const found = await lookup(`akute_request_id=eq.${encodeURIComponent(plan.requestId)}`);
    if (found.retry || found.missing) return found;
    const row = found.rows[0];
    if (row && (!plan.orderId || !row.akute_order_id || row.akute_order_id === plan.orderId)) return { row };
  }
  // An event that names an order or request we do not have belongs to a different lab order.
  if (plan.orderId || plan.requestId) return { row: null };
  if (plan.patientId) {
    const found = await lookup(
      `akute_patient_id=eq.${encodeURIComponent(plan.patientId)}&status=in.(pending,ordered,confirmed,results_available)&order=created_at.desc`,
    );
    if (found.retry || found.missing) return found;
    if (found.rows.length === 1) return { row: found.rows[0] };
    if (found.rows.length > 1) return { ambiguous: true };
  }
  return { row: null };
}

/** Keep a stored Akute id. A different incoming id is a different order. */
function linkedId(current, incoming) {
  if (current && incoming && current !== incoming) return { conflict: true };
  return { id: current || incoming || null };
}

function linkedIds(row, plan) {
  const orderId = linkedId(row.akute_order_id, plan.orderId);
  const requestId = linkedId(row.akute_request_id, plan.requestId);
  if (orderId.conflict || requestId.conflict) return null;
  return { akute_order_id: orderId.id, akute_request_id: requestId.id };
}

async function saveLabPatch(row, patch, opts) {
  const saved = await updateOrder(row.id, { ...patch, updated_at: new Date(opts.now || Date.now()).toISOString() }, opts);
  if (!saved?.row) return { retry: true };
  return { row: { ...row, ...saved.row } };
}

export async function deliverLabResult(row, opts = {}) {
  if (row?.results_email_at) return { sent: false, duplicate: true };
  const copy = labResultCopy();
  if (!labMailIsSafe(copy)) return { sent: false, reason: "unsafe_copy" };
  const email = patientEmail(row?.patient_email);
  if (!email) return { sent: false, reason: "bad_email" };
  const claim = opts.claimEmail || claimLabEmail;
  const release = opts.releaseEmail || releaseLabEmail;
  const claimed = await claim(row.id, opts);
  if (claimed?.duplicate) return { sent: false, duplicate: true };
  if (!claimed?.claimed) return { sent: false, reason: claimed?.reason || "store", retry: Boolean(claimed?.retry) };
  let result;
  try {
    const send = opts.send || sendLabResultEmail;
    result = await send(email, copy, { idempotencyKey: `lab-result/${row.id}`, env: opts.env, fetchImpl: opts.fetchImpl });
  } catch {
    result = { sent: false, reason: "error" };
  }
  if (!result?.sent) {
    await release(row.id, opts);
    const reason = result?.reason || "error";
    return { sent: false, reason, retry: reason !== "not_configured" && reason !== "bad_email" && reason !== "unsafe_copy" };
  }
  return { sent: true };
}

async function claimLabEmail(id, opts) {
  const orderId = safeVisitId(id);
  if (!orderId) return { claimed: false, reason: "bad_id" };
  const stamp = new Date(opts.now || Date.now()).toISOString();
  const got = await rest(`ispry_lab_orders?id=eq.${orderId}&results_email_at=is.null`, {
    method: "PATCH",
    body: { results_email_at: stamp, updated_at: stamp },
    prefer: "return=representation",
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
  if (!got.ok) return { claimed: false, reason: got.reason || "store", retry: Boolean(got.retry) };
  const row = first(got.data);
  return row ? { claimed: true } : { claimed: false, duplicate: true };
}

async function releaseLabEmail(id, opts) {
  const orderId = safeVisitId(id);
  if (!orderId) return;
  await rest(`ispry_lab_orders?id=eq.${orderId}`, {
    method: "PATCH",
    body: { results_email_at: null, updated_at: new Date(opts.now || Date.now()).toISOString() },
    env: opts.env,
    fetchImpl: opts.fetchImpl,
  });
}

export async function applyLabEvent(event, opts = {}) {
  const plan = planLabEvent(event);
  if (plan.ignore) return { ok: true, ignored: plan.ignore };
  const found = await findLabOrderForEvent(plan, opts);
  if (found?.missing) return { ok: true, ignored: "store_unavailable" };
  if (found?.retry) return { ok: false, retry: true };
  if (found?.ambiguous) return { ok: true, ignored: "ambiguous" };
  if (!found?.row) return { ok: true, ignored: "no_order" };
  const row = found.row;
  const ids = linkedIds(row, plan);
  if (!ids) return { ok: true, ignored: "order_mismatch" };

  if (plan.kind === "results" && plan.outcome === "cancelled") {
    const saved = await saveLabPatch(row, {
      status: nextLabStatus(row.status, "cancelled"),
      akute_report_id: plan.reportId || row.akute_report_id || null,
      ...ids,
    }, opts);
    if (saved.retry) return { ok: false, retry: true };
    return { ok: true, status: "cancelled" };
  }

  if (plan.kind === "results") {
    if (row.status === "results_available" && row.results_email_at) return { ok: true, duplicate: true, results: true };
    const saved = await saveLabPatch(row, {
      status: "results_available",
      akute_report_id: plan.reportId || row.akute_report_id || null,
      ...ids,
    }, opts);
    if (saved.retry) return { ok: false, retry: true };
    const mailed = await deliverLabResult({ ...row, ...saved.row, status: "results_available" }, opts);
    if (mailed.retry) return { ok: false, retry: true };
    return { ok: true, results: true };
  }

  if (plan.kind === "order_status") {
    const status = nextLabStatus(row.status, plan.status);
    const saved = await saveLabPatch(row, {
      status,
      ...ids,
    }, opts);
    if (saved.retry) return { ok: false, retry: true };
    return { ok: true, status };
  }
  return { ok: true, ignored: "unhandled" };
}

export function labCheck(env = process.env) {
  return {
    ok: true,
    akute_configured: Boolean(String(env?.AKUTE_API_KEY || "").trim() && safeLabId(env?.AKUTE_USER_ID)),
    lab_configured: labOrdersReady(env),
    store_configured: Boolean(serviceKey(env)),
    physician_allowlist: Boolean(String(env?.PHYSICIAN_EMAILS || "").trim()),
  };
}
