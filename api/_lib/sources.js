// Tracked-link sources and funnel stages. No imports, so the free Cloudflare
// site can use the same rules as the main site.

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
