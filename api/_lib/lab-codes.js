// Lab code finder for the physician ops page.
// GET /api/ops?check=lab_codes[&performer=<performer_organization_id>]
// Searches Akute's procedure catalog (GET /v1/procedures) for each curated
// panel at one lab, so the physician can pick the codes for AKUTE_LAB_PANELS
// without the Akute key leaving the server. Read-only: no order is placed.
// Returns catalog entries only (system, code, display). No patient data.

import { LAB_PANELS, procedureOf } from "./lab-orders.js";

const DEFAULT_BASE = "https://api.akutehealth.com/v1";
const PERFORMER_RE = /^[A-Za-z0-9_-]{1,80}$/;
const CALL_TIMEOUT_MS = 6000;
const MAX_CANDIDATES = 8;

/** Search terms per panel, tried in order until one returns a usable code. */
export const PANEL_SEARCHES = {
  cmp: ["comprehensive metabolic", "cmp"],
  lipid: ["lipid panel", "lipid"],
  a1c: ["hemoglobin a1c", "a1c"],
  tsh: ["tsh", "thyroid stimulating"],
  cbc: ["cbc", "complete blood count"],
};

export function safePerformerId(raw) {
  const s = String(raw || "").trim();
  return PERFORMER_RE.test(s) ? s : "";
}

function itemsOf(data) {
  if (Array.isArray(data)) return data;
  for (const key of ["data", "results", "items", "procedures"]) {
    if (Array.isArray(data?.[key])) return data[key];
  }
  return [];
}

/** One catalog entry → { system, code, display }, or null if it is not order-ready. */
export function candidateOf(item) {
  const direct = procedureOf(item);
  if (direct) return direct;
  const coding = Array.isArray(item?.coding) ? item.coding[0] : item?.code?.coding?.[0];
  if (!coding) return null;
  return procedureOf({ system: coding.system, code: coding.code, display: coding.display || item?.display || item?.name });
}

async function searchOnce({ base, key, performerId, term, fetchImpl }) {
  const ctrl = typeof AbortController === "function" ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), CALL_TIMEOUT_MS) : null;
  const qs = new URLSearchParams({ query: term, performer_organization_id: performerId, limit: "10" });
  try {
    const r = await fetchImpl(`${base}/procedures?${qs}`, {
      method: "GET",
      headers: { "X-API-Key": key, Accept: "application/json" },
      ...(ctrl ? { signal: ctrl.signal } : {}),
    });
    if (r.status === 401 || r.status === 403) return { status: "key_rejected", items: [] };
    if (!r.ok) return { status: "lookup_failed", items: [] };
    let data = null;
    try { data = await r.json(); } catch { data = null; }
    return { status: "ok", items: itemsOf(data) };
  } catch {
    return { status: "lookup_failed", items: [] };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

async function searchPanel(ctx, panel) {
  let lastStatus = "not_found";
  let skipped = 0;
  for (const term of PANEL_SEARCHES[panel.id] || [panel.label]) {
    const got = await searchOnce({ ...ctx, term });
    if (got.status !== "ok") {
      lastStatus = got.status;
      if (got.status === "key_rejected") break;
      continue;
    }
    const seen = new Set();
    const candidates = [];
    for (const item of got.items) {
      const c = candidateOf(item);
      if (!c) { skipped += 1; continue; }
      const id = `${c.system}|${c.code}`;
      if (seen.has(id)) continue;
      seen.add(id);
      candidates.push(c);
      if (candidates.length >= MAX_CANDIDATES) break;
    }
    if (candidates.length) return { id: panel.id, label: panel.label, status: "found", term, candidates, skipped };
    lastStatus = "not_found";
  }
  return { id: panel.id, label: panel.label, status: lastStatus, term: "", candidates: [], skipped };
}

/**
 * opts: { env, fetchImpl, performer }
 * performer overrides AKUTE_LAB_PERFORMER_ID for this search only.
 */
export async function findLabCodes(opts = {}) {
  const env = opts.env || process.env;
  const fetchImpl = opts.fetchImpl || fetch;
  const key = String(env.AKUTE_API_KEY || "").trim();
  const requested = String(opts.performer || "").trim();
  const performerId = safePerformerId(requested) || (requested ? "" : safePerformerId(env.AKUTE_LAB_PERFORMER_ID));
  const base = String(env.AKUTE_BASE_URL || DEFAULT_BASE).replace(/\/+$/, "");
  const out = {
    key_configured: Boolean(key),
    performer_id: performerId,
    performer_source: !performerId ? "" : requested ? "entered" : "env",
    environment: /staging/.test(base) ? "staging" : "production",
    panels: [],
  };
  if (requested && !performerId) return { ...out, error: "performer_invalid" };
  if (!key) return { ...out, error: "akute_key_missing" };
  if (!performerId) return { ...out, error: "performer_missing" };

  // Five panels at once stays inside Akute's 5-concurrent-request limit.
  const ctx = { base, key, performerId, fetchImpl };
  out.panels = await Promise.all(LAB_PANELS.map((panel) => searchPanel(ctx, panel)));
  if (out.panels.some((p) => p.status === "key_rejected")) out.error = "akute_key_rejected";
  return out;
}

/** AKUTE_LAB_PANELS JSON from one chosen candidate per panel. */
export function panelsJson(choices) {
  const out = {};
  for (const panel of LAB_PANELS) {
    const c = procedureOf(choices?.[panel.id]);
    if (c) out[panel.id] = [c];
  }
  return JSON.stringify(out);
}
