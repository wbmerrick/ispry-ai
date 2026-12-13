// Shared helpers for the free site's Cloudflare Pages Functions.
// Storage is the D1 database bound as `DB`. Nothing here logs request bodies.

export const SITE_ORIGINS = new Set([
  "https://ispry.ai",
  "https://www.ispry.ai",
]);

export function allowedOrigin(request, env = {}) {
  const origin = request.headers.get("origin") || "";
  if (!origin) return false;
  if (SITE_ORIGINS.has(origin)) return true;
  // The *.pages.dev preview address, before the domain is moved.
  const extra = String(env.EXTRA_ORIGIN || "");
  if (extra && origin === extra) return true;
  return /^https:\/\/[a-z0-9-]+\.ispry-ai\.pages\.dev$/.test(origin) || origin === "https://ispry-ai.pages.dev";
}

export function json(obj, status = 200) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export const clean = (s, max) =>
  String(s ?? "").replace(/[\u0000-\u001f<>]/g, " ").replace(/\s+/g, " ").trim().slice(0, max);

export const EMAIL_RE = /^[^@\s]{1,64}@[^@\s]{1,190}\.[a-z]{2,24}$/i;

export async function readJson(request) {
  return readJsonLimit(request, 8000);
}

export async function readJsonLimit(request, max) {
  const text = await request.text();
  if (text.length > max) return null;
  try {
    const v = JSON.parse(text);
    return v && typeof v === "object" ? v : null;
  } catch {
    return null;
  }
}

/** Central-time calendar day, matching the main site's daily counts. */
export function centralDay(now = new Date()) {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Chicago" }).format(now);
}

/** Simple daily ceiling per table, so a bot cannot fill the free database. */
export async function underDailyCap(db, table, cap) {
  const row = await db
    .prepare(`select count(*) as n from ${table} where created_at >= datetime('now', '-1 day')`)
    .first();
  return Number(row?.n || 0) < cap;
}
