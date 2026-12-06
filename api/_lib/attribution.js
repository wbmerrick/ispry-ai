// Marketing attribution: which channel brought a visitor, and how far they got.
// Counts only (day, source, stage). Nothing identifies a person.
// Sources and stages must match supabase/migrations/20261206010000_ispry_source_daily.sql.

import { supabaseConfig } from "../auth-config.js";

/** Tracked-link sources. ?src= values outside this list count as "other". */
export const SOURCES = [
  "tiktok", "instagram", "facebook", "youtube", "x", "linkedin", "reddit", "nextdoor",
  "google", "gbp", "bing", "news", "radio", "tv", "flyer", "card", "employer",
  "email", "sms", "referral", "pharmacy", "event", "other",
];
export const STAGES = ["visit", "chat", "signup", "intake", "checkout", "paid"];

const SOURCE_SET = new Set(SOURCES);
const STAGE_SET = new Set(STAGES);
const ALIASES = { ig: "instagram", fb: "facebook", meta: "facebook", yt: "youtube", twitter: "x", tt: "tiktok", "google-business": "gbp", gmb: "gbp", text: "sms" };

/** Normalize a ?src= / utm_source value. Unknown → "other"; empty → "". */
export function normalizeSource(raw) {
  const s = String(raw || "").trim().toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);
  if (!s) return "";
  const mapped = ALIASES[s] || s;
  return SOURCE_SET.has(mapped) ? mapped : "other";
}

export function normalizeStage(raw) {
  const s = String(raw || "").trim().toLowerCase();
  return STAGE_SET.has(s) ? s : "";
}

function serviceKey(env) {
  return String(env.SUPABASE_SERVICE_ROLE_KEY || "").trim();
}

/** Bump one (today, source, stage) counter. Never throws. */
export async function bumpSource(source, stage, opts = {}) {
  const env = opts.env || process.env;
  const src = normalizeSource(source);
  const stg = normalizeStage(stage);
  if (!src || !stg) return { saved: false, reason: "invalid" };
  const key = serviceKey(env);
  if (!key) return { saved: false, reason: "not_configured" };
  const base = (env.SUPABASE_URL && String(env.SUPABASE_URL).replace(/\/$/, "")) || supabaseConfig().url;
  try {
    const r = await (opts.fetchImpl || fetch)(`${base}/rest/v1/rpc/ispry_bump_source`, {
      method: "POST",
      headers: { apikey: key, Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      body: JSON.stringify({ p_source: src, p_stage: stg }),
    });
    return r.ok ? { saved: true } : { saved: false, reason: `http_${r.status}` };
  } catch {
    return { saved: false, reason: "unreachable" };
  }
}

/** Rows of {day, source, stage, count} → [{source, visit, chat, ...}] sorted by visits. */
export function summarizeSources(rows = [], startDay = "") {
  const by = new Map();
  for (const row of rows) {
    if (!row || (startDay && String(row.day || "") < startDay)) continue;
    const source = normalizeSource(row.source);
    const stage = normalizeStage(row.stage);
    const n = Number(row.count);
    if (!source || !stage || !Number.isInteger(n) || n < 0 || n > 1000000) continue;
    if (!by.has(source)) by.set(source, Object.fromEntries([["source", source], ...STAGES.map((s) => [s, 0])]));
    by.get(source)[stage] += n;
  }
  return [...by.values()].sort((a, b) => b.visit - a.visit || b.paid - a.paid || (a.source < b.source ? -1 : 1));
}
