// Medication list for the physician's Akute task only.
// Chart medications: GET /v1/medications?patient_id=
// External history already stored in Akute: GET /v1/medications/history/cached?patient_id=
// This module does not call GET /v1/medications/history. Akute documents that
// call as the one that logs Surescripts consent and starts a pull whose
// results arrive later by webhook (up to 10 minutes). See docs/medication-history.md.
// Drug names returned here are written onto the Akute task by the caller.
// They are not emailed and they are not stored in Supabase.

import { CONTEXT_END, CONTEXT_START, SAFETY_END, SAFETY_START } from "./chart-facts.js";

export const MED_HISTORY_UNAVAILABLE = "Medication history unavailable — check chart";

const DEFAULT_TIMEOUT_MS = 4000;
const MAX_MEDS = 12;
const MAX_LINE = 180;
const MAX_SELF = 400;
const PATIENT_ID = /^[A-Za-z0-9_-]{1,80}$/;

const NAME_KEYS = ["name", "medication_name", "display_name", "drug_name", "medication", "title"];
const STRENGTH_KEYS = ["strength", "dosage", "dose"];
const SIG_KEYS = ["directions", "sig", "patient_directions", "signature"];
const STATUS_KEYS = ["status"];

const MED_LABEL = /^(?:current\s+)?(?:medications?|medicines?|meds)$/i;
const LABELED = /^\s*(?:[-*•]\s*|\d+[.)]\s*)?(?:\*\*|__)?([^:\n]{1,80}?)\s*(?:\*\*|__)?\s*:\s*(.*)$/;
const BULLET = /^\s*(?:[-*•]|\d+[.)])\s+\S/;
const NONE_RE = /^(?:none|no|no medications|no meds|n\/a|na|not sure|unknown|denies|none reported|nothing)\.?$/i;
const STOP_LABEL = /^(?:problem|most likely|allerg(?:y|ies)|warning signs|red-flag|deterministic|spry metadata|model|prompt|synopsis|other possibilities|next steps)\b/i;

export function medHistoryEnabled(env = process.env) {
  return String(env?.AKUTE_MED_HISTORY ?? "").trim() === "1";
}

export function medHistoryTimeoutMs(env = process.env) {
  const n = Number(env?.AKUTE_MED_HISTORY_TIMEOUT_MS);
  if (!Number.isFinite(n) || n < 500 || n > 15000) return DEFAULT_TIMEOUT_MS;
  return Math.floor(n);
}

function esc(s) {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

function plain(s, max) {
  const t = String(s ?? "")
    .replace(/<[^>]*>/g, "")
    .replace(/[<>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function firstField(obj, keys) {
  for (const key of keys) {
    const value = obj?.[key];
    if (typeof value === "string" && value.trim()) return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

export function formatMedicationLine(med) {
  if (!med || typeof med !== "object") return "";
  const name = plain(firstField(med, NAME_KEYS), 120);
  if (!name) return "";
  const strength = plain(firstField(med, STRENGTH_KEYS), 40);
  const sig = plain(firstField(med, SIG_KEYS), 80);
  const status = plain(firstField(med, STATUS_KEYS), 24);
  let label = name;
  if (strength && !name.toLowerCase().includes(strength.toLowerCase())) label = `${name} ${strength}`;
  const bits = [label];
  if (sig) bits.push(sig);
  if (status) bits.push(status);
  return plain(bits.join(" — "), MAX_LINE);
}

function unwrapList(payload) {
  if (Array.isArray(payload)) return payload;
  if (!payload || typeof payload !== "object") return [];
  for (const key of ["medications", "data", "results", "items"]) {
    if (Array.isArray(payload[key])) return payload[key];
  }
  if (payload.data && typeof payload.data === "object") return unwrapList(payload.data);
  return [];
}

/** Medication rows from an Akute list, a `{ medications: [] }` body, or a cached-history wrapper. */
export function medicationsFromPayload(payload) {
  const out = [];
  for (const row of unwrapList(payload)) {
    if (!row || typeof row !== "object" || Array.isArray(row)) continue;
    if (Array.isArray(row.medications)) {
      out.push(...medicationsFromPayload(row.medications));
      continue;
    }
    if (formatMedicationLine(row)) out.push(row);
  }
  return out;
}

/**
 * Labeled medication lines already in the Spry synopsis.
 * Absent when the synopsis has no medications label — the synopsis bullets
 * still carry the rest of the text on the task.
 */
export function selfReportedMedications(summary) {
  const lines = String(summary || "").split(/\n/);
  const chunks = [];
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(LABELED);
    if (!match || !MED_LABEL.test(match[1].trim())) continue;
    const parts = [];
    if (match[2].trim()) parts.push(match[2].trim());
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      if (!next.trim()) break;
      const labeled = next.match(LABELED);
      if (labeled && STOP_LABEL.test(labeled[1].trim())) break;
      if (labeled && !BULLET.test(next)) break;
      if (!BULLET.test(next)) break;
      parts.push(next.replace(/^\s*(?:[-*•]\s*|\d+[.)]\s*)/, "").trim());
      i += 1;
    }
    if (parts.length) chunks.push(parts.join("; "));
  }
  if (!chunks.length) return { present: false, text: "" };
  const text = plain(chunks.join("; "), MAX_SELF);
  if (!text) return { present: false, text: "" };
  if (NONE_RE.test(text)) return { present: true, text: "None reported." };
  return { present: true, text };
}

function listItems(meds, failed) {
  if (failed) return [MED_HISTORY_UNAVAILABLE];
  const lines = (meds || []).map(formatMedicationLine).filter(Boolean);
  if (!lines.length) return ["None on file."];
  const shown = lines.slice(0, MAX_MEDS);
  if (lines.length > MAX_MEDS) shown.push(`+ ${lines.length - MAX_MEDS} more in the chart.`);
  return shown;
}

/**
 * Labeled block for the Akute task. `plain` is the text form; `html` is a
 * fragment the task description can append. Both are empty when there is
 * nothing to add (the caller uses that for the flag-off case).
 */
export function medicationSection({
  chart = [],
  external = [],
  chartError = false,
  externalError = false,
  selfReported = { present: false, text: "" },
} = {}) {
  const self = selfReported?.present ? selfReported.text : "";
  const bothFailed = chartError && externalError;
  const plainLines = ["Medication history"];
  const htmlParts = ["<div><b>Medication history</b></div>"];
  if (bothFailed) {
    plainLines.push(MED_HISTORY_UNAVAILABLE);
    htmlParts.push(`<div>${esc(MED_HISTORY_UNAVAILABLE)}</div>`);
  } else {
    const chartItems = listItems(chart, chartError);
    const externalItems = listItems(external, externalError);
    plainLines.push("Chart medications (Akute):");
    plainLines.push(...chartItems.map((item) => `- ${item}`));
    plainLines.push("External medication history (Surescripts, cached in Akute):");
    plainLines.push(...externalItems.map((item) => `- ${item}`));
    htmlParts.push("<div>Chart medications (Akute):</div>");
    htmlParts.push(`<ul>${chartItems.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`);
    htmlParts.push("<div>External medication history (Surescripts, cached in Akute):</div>");
    htmlParts.push(`<ul>${externalItems.map((item) => `<li>${esc(item)}</li>`).join("")}</ul>`);
  }
  if (self) {
    plainLines.push("Patient-reported medications (intake synopsis):");
    plainLines.push(`- ${self}`);
    htmlParts.push("<div>Patient-reported medications (intake synopsis):</div>");
    htmlParts.push(`<ul><li>${esc(self)}</li></ul>`);
  }
  return { plain: plainLines.join("\n"), html: htmlParts.join("") };
}

const FLAG_LINE = /^Deterministic red-flag screen \(independent of the AI\):[^\n]*$/m;
const META_LINE = /^Spry metadata \(non-clinical\):[^\n]*$/m;

/**
 * Shorten a task body only when Akute rejects a long description.
 * Kept whole, in order: the red-flag rule-id line, then safety facts
 * (allergies and pregnancy before later lines in that block), then
 * patient-reported context, then the model/prompt line. The medication
 * block is shortened before the synopsis. Safety lines are dropped from
 * the bottom of that block only after context, medications, and the
 * synopsis no longer fit.
 */
function glue(parts) {
  return parts.filter(Boolean).join("\n\n");
}

function takeMarked(text, start, end) {
  const at = text.indexOf(start);
  if (at < 0) return { block: "", rest: text };
  const stop = text.indexOf(end, at);
  if (stop < 0) return { block: "", rest: text };
  const block = text.slice(at, stop + end.length).trim();
  const rest = `${text.slice(0, at)}${text.slice(stop + end.length)}`.replace(/\n{3,}/g, "\n\n");
  return { block, rest };
}

/** Drop lines from the bottom of a marked block until it fits, keeping the heading. */
function shrinkMarked(block, room) {
  if (!block || room <= 0) return "";
  if (block.length <= room) return block;
  const lines = block.split("\n");
  const end = lines[lines.length - 1];
  const mid = lines.slice(1, -1);
  while (mid.length > 0) {
    mid.pop();
    const candidate = [lines[0], ...mid, end].join("\n");
    if (candidate.length <= room) return candidate;
  }
  const markers = [lines[0], end].join("\n");
  if (markers.length <= room) return markers;
  return lines[0].slice(0, room);
}

export function fitTaskDescription(text, max = 2000) {
  const full = String(text || "");
  if (full.length <= max) return full;
  const safetyCut = takeMarked(full, SAFETY_START, SAFETY_END);
  const contextCut = takeMarked(safetyCut.rest, CONTEXT_START, CONTEXT_END);
  let safety = safetyCut.block;
  let context = contextCut.block;
  const working = contextCut.rest;
  const medAt = working.lastIndexOf("\n\nMedication history\n");
  let med = medAt >= 0 ? working.slice(medAt + 2) : "";
  const core = medAt >= 0 ? working.slice(0, medAt) : working;
  const flag = core.match(FLAG_LINE)?.[0] || "";
  const meta = core.match(META_LINE)?.[0] || "";
  let head = core;
  if (flag) head = head.replace(flag, "");
  if (meta) head = head.replace(meta, "");
  head = head.replace(/\n{3,}/g, "\n\n").trim();

  // Sacrifice the synopsis first, then chart medication history, then
  // context from the bottom, then safety facts from the bottom. Allergies
  // stay above pregnancy, medicines, and the later safety lines.
  const shorten = (block, room) => {
    if (!block || room <= 0) return "";
    if (block.length <= room) return block;
    return block.slice(0, room).trimEnd();
  };
  const build = () => glue([flag, safety, context, head, meta, med]);
  if (build().length <= max) return build();

  let rest = glue([flag, safety, context, meta, med]);
  let room = max - rest.length - (head ? 2 : 0);
  head = shorten(head, room);
  if (build().length <= max) return build();

  head = "";
  rest = glue([flag, safety, context, meta]);
  room = max - rest.length - (med ? 2 : 0);
  med = shorten(med, room);
  if (build().length <= max) return build();

  med = "";
  rest = glue([flag, safety, meta]);
  room = max - rest.length - (context ? 2 : 0);
  context = shrinkMarked(context, room);
  if (build().length <= max) return build();

  context = "";
  rest = glue([flag, meta]);
  room = max - rest.length - (safety ? 2 : 0);
  safety = shrinkMarked(safety, room);
  const out = build();
  return out.length <= max ? out : out.slice(0, max);
}

function timeoutSignal(ms) {
  if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
    try { return AbortSignal.timeout(ms); } catch { /* older runtimes */ }
  }
  const ctrl = new AbortController();
  setTimeout(() => ctrl.abort(), ms);
  return ctrl.signal;
}

async function getJson(fetchImpl, url, headers, ms) {
  const signal = timeoutSignal(ms);
  let timer;
  const timed = new Promise((_, reject) => {
    timer = setTimeout(() => {
      const err = new Error("timeout");
      err.name = "TimeoutError";
      reject(err);
    }, ms);
  });
  const request = Promise.resolve()
    .then(() => fetchImpl(url, { method: "GET", headers, signal }))
    .then(async (res) => {
      const text = await res.text();
      if (!res.ok) {
        const err = new Error(`http_${res.status}`);
        err.status = res.status;
        throw err;
      }
      if (!String(text || "").trim()) return null;
      try {
        return JSON.parse(text);
      } catch {
        throw new Error("bad_json");
      }
    });
  // The loser of the race can still reject after the winner settles.
  request.catch(() => {});
  timed.catch(() => {});
  try {
    return await Promise.race([request, timed]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Read chart medications and cached external history. Never throws.
 * Flag off: no network, empty plain/html so the task text is unchanged.
 */
export async function loadMedicationHistory({
  patientId,
  summary,
  env = process.env,
  fetchImpl = fetch,
  timeoutMs,
} = {}) {
  const selfReported = selfReportedMedications(summary);
  if (!medHistoryEnabled(env)) {
    return { enabled: false, plain: "", html: "", chartError: false, externalError: false, selfReported };
  }
  const ms = timeoutMs ?? medHistoryTimeoutMs(env);
  const id = PATIENT_ID.test(String(patientId || "")) ? String(patientId) : "";
  if (!id || !String(env?.AKUTE_API_KEY || "").trim()) {
    const section = medicationSection({ chartError: true, externalError: true, selfReported });
    return { enabled: true, chartError: true, externalError: true, selfReported, ...section };
  }
  const base = String(env.AKUTE_BASE_URL || "https://api.akutehealth.com/v1").replace(/\/$/, "");
  const headers = { "X-API-Key": String(env.AKUTE_API_KEY), Accept: "application/json" };
  const chartUrl = `${base}/medications?${new URLSearchParams({ patient_id: id })}`;
  const cachedUrl = `${base}/medications/history/cached?${new URLSearchParams({ patient_id: id })}`;
  const [chart, external] = await Promise.all([
    getJson(fetchImpl, chartUrl, headers, ms).then(
      (data) => ({ ok: true, meds: medicationsFromPayload(data) }),
      () => ({ ok: false, meds: [] }),
    ),
    getJson(fetchImpl, cachedUrl, headers, ms).then(
      (data) => ({ ok: true, meds: medicationsFromPayload(data) }),
      () => ({ ok: false, meds: [] }),
    ),
  ]);
  const section = medicationSection({
    chart: chart.meds,
    external: external.meds,
    chartError: !chart.ok,
    externalError: !external.ok,
    selfReported,
  });
  return {
    enabled: true,
    chartError: !chart.ok,
    externalError: !external.ok,
    selfReported,
    ...section,
  };
}
