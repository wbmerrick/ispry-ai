// Patient-reported facts for the physician's Akute task.
// Identifiers (name, date of birth, phone, address, pharmacy contact) are
// collected on the site form and rendered here. They are never added to a
// model request. Clinical lines Spry gathered stay in the synopsis and are
// copied into labeled sections. Everything is patient-reported, not verified.

import { mergeRedFlagScreens, screenHistoryList, screenRedFlags, stripWarningSection } from "./red-flags.js";

export const SAFETY_START = "Patient-reported safety facts (not verified):";
export const SAFETY_END = "End of patient-reported safety facts.";
export const CONTEXT_START = "Patient-reported context (not verified):";
export const CONTEXT_END = "End of patient-reported context.";

/** Pathways where a prescription is a likely result, so a pharmacy is required. */
export const RX_PATHWAYS = new Set([
  "weight-loss",
  "ed",
  "refill",
  "uti",
  "sore-throat",
  "sinus",
  "hair-loss",
  "sick",
]);

export const CALLBACK_WINDOWS = {
  morning: "Morning (about 8am to noon)",
  afternoon: "Afternoon (about noon to 5pm)",
  evening: "Evening (about 5pm to 8pm)",
  anytime: "Anytime",
};

export const PREGNANCY_ANSWERS = {
  not_pregnant: "Not pregnant and not breastfeeding",
  pregnant: "Pregnant",
  breastfeeding: "Breastfeeding",
  both: "Pregnant and breastfeeding",
  not_sure: "Not sure",
};

const NKDA_RE =
  /^(?:n\/?kda|nka|no(?:ne)?(?:\s+known)?(?:\s+(?:drug|medication))?\s+allerg(?:y|ies)|no allergies|none|no|nothing)\.?$/i;
const NO_MEDS_RE = /^(?:none|no|no medications|no meds|no medicines|nothing|n\/a|na)\.?$/i;
const LABEL_RE = /^\s*(?:[-*•]\s*|\d+[.)]\s*)?(?:\*\*|__)?([^:\n]{1,60}?)\s*(?:\*\*|__)?\s*:\s*(.*)$/;
const BULLET_RE = /^\s*(?:[-*•]|\d+[.)])\s+\S/;

const FACT_KEYS = new Map([
  ["chief concern", "chief"],
  ["allergies", "allergies"],
  ["allergy", "allergies"],
  ["drug allergies", "allergies"],
  ["medications", "medications"],
  ["medication", "medications"],
  ["medicines", "medications"],
  ["medicine", "medications"],
  ["meds", "medications"],
  ["current medications", "medications"],
  ["current medicines", "medications"],
  ["kidney disease", "kidney"],
  ["kidney", "kidney"],
  ["liver disease", "liver"],
  ["liver", "liver"],
  ["past history", "history"],
  ["history", "history"],
  ["pertinent history", "history"],
  ["height", "height"],
  ["weight", "weight"],
  ["blood pressure", "bp"],
  ["bp", "bp"],
  ["prior treatment", "prior"],
  ["tried", "prior"],
  ["last visit or labs", "labs"],
  ["last visit", "labs"],
  ["labs", "labs"],
  ["red flags negative", "negatives"],
  ["pertinent negatives", "negatives"],
  ["pregnancy", "pregnancy"],
  ["glp-1 safety", "glp1"],
  ["glp1 safety", "glp1"],
  ["ed safety", "ed"],
  ["refill details", "refill"],
]);

/**
 * Where the patient wants a GLP-1 sent if the physician prescribes one.
 * Patient preference only. The physician still chooses the medicine and the pharmacy.
 */
export const GLP1_PHARMACY_CHOICES = Object.freeze({
  local: "Their preferred pharmacy listed below.",
  maker: "The drug maker's self-pay pharmacy for the lowest cash price (LillyDirect for Zepbound or Foundayo; NovoCare Pharmacy for Wegovy). Both take e-prescriptions; cash only, insurance not used.",
  not_sure: "Not sure. Discuss options with the patient.",
});

export function escapeHtml(value) {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function clip(value, max = 500) {
  const t = String(value ?? "").replace(/\s+/g, " ").trim();
  if (t.length <= max) return t;
  return `${t.slice(0, Math.max(1, max - 1)).trimEnd()}…`;
}

function plainText(value, max = 500) {
  return clip(value, max).replace(/[<>]/g, "");
}

export function normalizeAllergies(value) {
  const t = clip(value, 500);
  if (!t) return "";
  if (NKDA_RE.test(t.replace(/[<>]/g, ""))) return "No known drug allergies";
  return t;
}

export function normalizeMedications(value) {
  const t = clip(value, 800);
  if (!t) return "";
  if (NO_MEDS_RE.test(t.replace(/[<>]/g, ""))) return "None reported";
  return t;
}

export function pregnancyApplies(sex) {
  return sex === "female" || sex === "other" || sex === "unknown";
}

export function pharmacyRequired(pathway, kind) {
  if (RX_PATHWAYS.has(String(pathway || ""))) return true;
  return kind === "weight-loss" || kind === "ed" || kind === "refill";
}

export function safetyPathway(pathway, kind) {
  const id = String(pathway || "");
  if (id === "weight-loss" || id === "ed" || id === "refill") return id;
  if (kind === "weight-loss" || kind === "ed" || kind === "refill") return kind;
  return "";
}

/** Whole years on `now` (ms) from an ISO date. Null when the date is not usable. */
export function ageOn(dob, now = Date.now()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(String(dob || ""))) return null;
  const [y, m, d] = dob.split("-").map(Number);
  const n = new Date(now);
  if (Number.isNaN(n.getTime())) return null;
  let age = n.getUTCFullYear() - y;
  const month = n.getUTCMonth() + 1 - m;
  if (month < 0 || (month === 0 && n.getUTCDate() < d)) age -= 1;
  if (!Number.isFinite(age)) return null;
  return age;
}

export function formatPhone(value) {
  const d = String(value || "").replace(/\D/g, "").slice(-10);
  if (d.length !== 10) return "";
  return `${d.slice(0, 3)}-${d.slice(3, 6)}-${d.slice(6)}`;
}

function feetInches(feet, inches) {
  const f = Number(feet);
  const i = Number(inches || 0);
  if (!Number.isFinite(f) || !Number.isFinite(i)) return null;
  if (f < 3 || f > 7 || i < 0 || i >= 12) return null;
  return f * 12 + i;
}

export function parseHeightInches(text) {
  const s = String(text || "");
  if (!s.trim() || /not sure|unknown|n\/a/i.test(s)) return null;
  const ft = s.match(/(\d)\s*(?:'|ft|feet|foot)\s*(\d{1,2})?/i);
  if (ft) return feetInches(ft[1], ft[2] || 0);
  const cm = s.match(/(\d{2,3}(?:\.\d+)?)\s*cm\b/i);
  if (cm) return Number(cm[1]) / 2.54;
  const meters = s.match(/(\d(?:\.\d+)?)\s*m\b/i);
  if (meters) return Number(meters[1]) * 39.3700787;
  const inches = s.match(/(\d{2,3}(?:\.\d+)?)\s*(?:in|inches|")\b/i);
  if (inches) return Number(inches[1]);
  return null;
}

export function parseWeightPounds(text) {
  const s = String(text || "");
  if (!s.trim() || /not sure|unknown|n\/a/i.test(s)) return null;
  const kg = s.match(/(\d{2,3}(?:\.\d+)?)\s*kg\b/i);
  if (kg) return Number(kg[1]) * 2.2046226218;
  const lb = s.match(/(\d{2,3}(?:\.\d+)?)\s*(?:lbs?|pounds?)\b/i);
  if (lb) return Number(lb[1]);
  const bare = s.trim().match(/^(\d{2,3}(?:\.\d+)?)$/);
  if (bare) return Number(bare[1]);
  return null;
}

/** BMI from patient-reported height and weight. Null when it cannot be calculated. */
export function computeBmi(heightText, weightText) {
  const inches = parseHeightInches(heightText);
  const pounds = parseWeightPounds(weightText);
  if (inches == null || pounds == null) return null;
  if (inches < 48 || inches > 90 || pounds < 70 || pounds > 700) return null;
  const bmi = (pounds / (inches * inches)) * 703;
  if (!Number.isFinite(bmi) || bmi < 10 || bmi > 90) return null;
  return Math.round(bmi * 10) / 10;
}

function canonicalLabel(raw) {
  const key = String(raw || "")
    .replace(/[*_`]/g, "")
    .trim()
    .toLowerCase();
  return FACT_KEYS.get(key) || "";
}

/** Labeled lines Spry was instructed to put in the synopsis. Later lines win. */
export function labeledFacts(summary) {
  const out = {};
  const lines = String(summary || "").split(/\n/);
  for (let i = 0; i < lines.length; i++) {
    const match = lines[i].match(LABEL_RE);
    if (!match) continue;
    const key = canonicalLabel(match[1]);
    if (!key) continue;
    const parts = [];
    if (match[2].trim()) parts.push(match[2].trim());
    while (i + 1 < lines.length) {
      const next = lines[i + 1];
      if (!next.trim() || LABEL_RE.test(next) || !BULLET_RE.test(next)) break;
      parts.push(next.replace(/^\s*(?:[-*•]|\d+[.)])\s+/, "").trim());
      i += 1;
    }
    const text = clip(parts.join("; "), 400);
    if (text) out[key] = text;
  }
  return out;
}

function sentenceChunks(text) {
  return String(text || "")
    .split(/\n+|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Short quote of the patient's own words. Prefers a Chief concern line.
 * Skips visit-basics boilerplate and any sentence the red-flag screen hits,
 * so a screening phrase is not copied onto the chart (the rule id already is).
 */
export function chiefConcernExcerpt({ summary = "", intakeText = "" } = {}) {
  const labeled = labeledFacts(summary).chief;
  if (labeled) {
    const quoted = labeled.trim();
    const unquoted = (
      (quoted.startsWith('"') && quoted.endsWith('"')) ||
      (quoted.startsWith("“") && quoted.endsWith("”"))
    ) ? quoted.slice(1, -1) : quoted;
    return clip(unquoted, 280);
  }
  const raw = String(intakeText || "")
    .replace(/Visit basics\s*[—-][^\n]*/gi, " ")
    .replace(/\[PATHWAY_INTAKE\]/gi, " ");
  // The handoff sends intake_text for the red-flag screen. A blob that
  // trips that screen stays off the chart; the rule id is filed instead.
  if (screenRedFlags(raw).hits.length) return "";
  const kept = [];
  for (const sentence of sentenceChunks(raw)) {
    if (/^visit basics\b/i.test(sentence)) continue;
    kept.push(sentence);
    if (kept.join(" ").length >= 240) break;
  }
  return clip(kept.join(" "), 280);
}

function gap(kind) {
  if (kind === "kidney" || kind === "liver") return "Not recorded — confirm before prescribing.";
  return "Not recorded.";
}

function pathwayGap(which) {
  if (which === "weight-loss") {
    return "Not recorded — confirm medullary thyroid cancer or MEN2, pancreatitis, and gallbladder disease before prescribing.";
  }
  if (which === "ed") {
    return "Not recorded — confirm nitrate or riociguat use and exertional symptoms before prescribing.";
  }
  if (which === "refill") {
    return "Not recorded — confirm last prescriber, current dose, and the date of last labs before prescribing.";
  }
  return "";
}

function push(lines, label, value) {
  lines.push({ label, value: clip(value, 500) || "Not recorded." });
}

/**
 * First error for a prescribing handoff, or "" when the form is complete.
 * Red-flag emergencies are the caller's job and are not re-checked here.
 */
export function chartFactError({
  allergies = "",
  medications = "",
  sex = "",
  pregnancy = "",
  pathway = "",
  kind = "",
  pharmacyName = "",
  pharmacyCity = "",
  pharmacyPhone = "",
  callbackWindow = "",
} = {}) {
  if (!normalizeAllergies(allergies)) {
    return "Please list drug allergies and the reaction, or write No known drug allergies.";
  }
  if (!normalizeMedications(medications)) {
    return "Please list current medicines, including over-the-counter medicines and supplements, or write None.";
  }
  if (pregnancyApplies(sex) && !PREGNANCY_ANSWERS[pregnancy]) {
    return "Please answer pregnancy and breastfeeding.";
  }
  if (!CALLBACK_WINDOWS[callbackWindow]) {
    return "Please choose the best time for a callback.";
  }
  const rx = pharmacyRequired(pathway, kind);
  const name = clip(pharmacyName, 120);
  const city = clip(pharmacyCity, 120);
  const phone = String(pharmacyPhone || "").replace(/\D/g, "");
  if (rx && (!name || !city)) {
    return "Please add your preferred pharmacy name and city so a prescription can be sent.";
  }
  if (rx && phone.length !== 10) {
    return "Please add a 10-digit pharmacy phone number.";
  }
  if (!rx && phone && phone.length !== 10) {
    return "Enter a 10-digit pharmacy phone, or leave it blank.";
  }
  return "";
}

function htmlLines(heading, lines) {
  const body = lines
    .map((line) => `<div><b>${escapeHtml(line.label)}:</b> ${escapeHtml(line.value)}</div>`)
    .join("");
  return `<div><b>${escapeHtml(heading)}</b></div>${body}`;
}

function plainBlock(start, lines, end) {
  return [start, ...lines.map((line) => `${line.label}: ${plainText(line.value)}`), end].join("\n");
}

/**
 * Safety block (kept first if a fallback description is shortened) and the
 * rest of the patient-reported context. HTML is escaped. Plain text strips
 * angle brackets and is not entity-encoded, so a physician can read it.
 */
export function intakeChartSections({
  summary = "",
  intakeText = "",
  sex = "unknown",
  dateOfBirth = "",
  now = Date.now(),
  allergies = "",
  medications = "",
  pregnancy = "",
  pharmacyName = "",
  pharmacyCity = "",
  pharmacyPhone = "",
  callbackPhone = "",
  callbackWindow = "",
  pathway = "",
  kind = "",
  glp1Pharmacy = "",
} = {}) {
  const facts = labeledFacts(summary);
  const allergyText = normalizeAllergies(allergies) || facts.allergies || "Not recorded — confirm before prescribing.";
  const medText = normalizeMedications(medications) || facts.medications || "Not recorded — confirm before prescribing.";
  let pregnancyText;
  if (!pregnancyApplies(sex)) {
    pregnancyText = "Not applicable (sex at birth male).";
  } else if (PREGNANCY_ANSWERS[pregnancy]) {
    pregnancyText = PREGNANCY_ANSWERS[pregnancy];
  } else if (facts.pregnancy) {
    pregnancyText = facts.pregnancy;
  } else {
    pregnancyText = "Not recorded — confirm before prescribing.";
  }

  const sexLabel = ["male", "female", "other", "unknown"].includes(sex) ? sex : "unknown";
  const age = ageOn(dateOfBirth, now);
  const dobText = /^\d{4}-\d{2}-\d{2}$/.test(dateOfBirth)
    ? `${dateOfBirth}${age == null ? "" : ` (age ${age})`}`
    : "Not recorded.";

  const safety = [];
  push(safety, "Allergies", allergyText);
  push(safety, "Pregnancy / breastfeeding", pregnancyText);
  push(safety, "Current medications, including OTC and supplements", medText);
  push(safety, "Sex at birth", sexLabel);
  push(safety, "Date of birth", dobText);
  push(safety, "Kidney disease", facts.kidney || gap("kidney"));
  push(safety, "Liver disease", facts.liver || gap("liver"));

  const which = safetyPathway(pathway, kind);
  if (which === "weight-loss") push(safety, "GLP-1 safety", facts.glp1 || pathwayGap(which));
  if (which === "ed") push(safety, "ED safety", facts.ed || pathwayGap(which));
  if (which === "refill") push(safety, "Refill details", facts.refill || pathwayGap(which));
  push(safety, "Pertinent negatives", facts.negatives || "Not recorded in the Spry summary.");

  const height = facts.height || "";
  const weight = facts.weight || "";
  const bmi = computeBmi(height, weight);
  const bmiText = bmi == null
    ? "Not calculated (height or weight was not a usable patient-reported number)."
    : `${bmi.toFixed(1)} (calculated from patient-reported height and weight, not verified)`;

  const pharmacyBits = [clip(pharmacyName, 120), clip(pharmacyCity, 120), formatPhone(pharmacyPhone)]
    .filter(Boolean);
  const callback = formatPhone(callbackPhone);
  const when = CALLBACK_WINDOWS[callbackWindow] || "";

  const context = [];
  push(context, "Height", height || "Not recorded.");
  push(context, "Weight", weight || "Not recorded.");
  push(context, "BMI", bmiText);
  push(context, "Blood pressure", facts.bp || "Not known.");
  push(context, "Past history", facts.history || "Not recorded.");
  push(context, "Prior treatment", facts.prior || "Not recorded.");
  push(context, "Last visit or labs", facts.labs || "Not recorded.");
  push(context, "Chief concern (patient's words)", chiefConcernExcerpt({ summary, intakeText }) || "Not recorded.");
  push(context, "Preferred pharmacy", pharmacyBits.join(", ") || "Not recorded.");
  if (which === "weight-loss") {
    push(context, "GLP-1 pharmacy preference", GLP1_PHARMACY_CHOICES[glp1Pharmacy] || "Not recorded.");
  }
  push(context, "Best callback phone", callback || "Not recorded.");
  push(context, "Best time to call", when || "Not recorded.");

  return {
    safetyPlain: plainBlock(SAFETY_START, safety, SAFETY_END),
    contextPlain: plainBlock(CONTEXT_START, context, CONTEXT_END),
    safetyHtml: htmlLines(SAFETY_START.replace(/:$/, ""), safety),
    contextHtml: htmlLines(CONTEXT_START.replace(/:$/, ""), context),
  };
}

const REMOVED = "[removed]";

/**
 * Drop direct identifiers from text before it is sent to a model.
 * Clinical words stay. Age and sex in a Visit basics line stay.
 * A date, phone, email, street address, or labeled name/pharmacy/address line goes.
 */
/**
 * Story text can still stop a visit. Allergy and medication lists are past
 * history unless the patient says the reaction is happening now.
 */
export function screenForFiling({ summary = "", intakeText = "", allergies = "", medications = "", ageYears } = {}) {
  const story = screenRedFlags(
    [stripWarningSection(summary), stripWarningSection(intakeText)].filter(Boolean).join("\n"),
    { ageYears },
  );
  const listed = [allergies, medications].map((s) => String(s || "").trim()).filter(Boolean).join("\n");
  if (!listed) return story;
  return mergeRedFlagScreens(story, screenHistoryList(listed, { ageYears }));
}

export function redactIdentifiers(text) {
  let s = String(text ?? "");
  s = s.replace(
    /^([^\n]*\b(?:pharmac(?:y|ies)|street address|mailing address|home address|address|date of birth|birthdate|birth date|dob|phone|mobile|cell|callback(?:\s+phone|\s+number)?|e-?mail|full name|first name|last name|patient name)\b[^\n:=]{0,40}[:=]\s*)(\S[^\n]*)$/gim,
    `$1${REMOVED}`,
  );
  s = s.replace(/\bmy name is\s+\S+(?:\s+\S+){0,2}/gi, `my name is ${REMOVED}`);
  s = s.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, REMOVED);
  s = s.replace(/\b\d{3}-\d{2}-\d{4}\b/g, REMOVED);
  s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, REMOVED);
  s = s.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, REMOVED);
  s = s.replace(
    /\b(?:\+?1[\s.-]*)?(?:\(\s*\d{3}\s*\)|\d{3})[\s.-]*\d{3}[\s.-]*\d{4}\b/g,
    REMOVED,
  );
  s = s.replace(/\b\d{10,11}\b/g, REMOVED);
  s = s.replace(
    /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){0,4}(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|court|ct|highway|hwy)\b\.?/gi,
    REMOVED,
  );
  return s;
}

export function messagesForModel(messages) {
  return (Array.isArray(messages) ? messages : []).map((m) => ({
    role: m?.role === "assistant" ? "assistant" : "user",
    content: redactIdentifiers(m?.content),
  }));
}
