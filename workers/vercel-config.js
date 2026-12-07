// Redirects, response headers, and cron paths taken from vercel.json so
// Cloudflare and Vercel stay on the same rules. vercel.json is unchanged.

import vercel from "../vercel.json" with { type: "json" };

export const vercelConfig = vercel;

const redirects = new Map();
for (const rule of vercel.redirects || []) {
  redirects.set(rule.source, rule);
}

const headerRules = (vercel.headers || []).map((group) => ({
  source: group.source,
  test: patternToRegExp(group.source),
  headers: group.headers || [],
}));

function patternToRegExp(pattern) {
  let source = "^";
  for (let i = 0; i < pattern.length; i++) {
    if (pattern.startsWith("(.*)", i)) {
      source += "(.*)";
      i += 3;
      continue;
    }
    const c = pattern[i];
    source += /[\\^$+?.()|[\]{}]/.test(c) ? `\\${c}` : c;
  }
  return new RegExp(`${source}$`);
}

/** Exact vercel.json redirect, plus a trailing slash on the same path. */
export function redirectFor(pathname, search = "") {
  if (!pathname) return null;
  const bare = pathname.length > 1 && pathname.endsWith("/") ? pathname.slice(0, -1) : pathname;
  const rule = redirects.get(bare);
  if (!rule) return null;
  let location = rule.destination;
  if (search) {
    location += location.includes("?") ? `&${search.replace(/^\?/, "")}` : search;
  }
  return { location, status: rule.permanent ? 308 : 307 };
}

/**
 * Headers from vercel.json for this path.
 * Strict-Transport-Security is omitted when `https` is false so local
 * wrangler dev does not pin the browser to HTTPS on localhost.
 * A 404 also gets X-Robots-Tag: noindex. /404.html already has that rule.
 */
export function headersFor(pathname, { https = true, notFound = false } = {}) {
  const out = [];
  const seen = new Set();
  for (const group of headerRules) {
    if (!group.test.test(pathname)) continue;
    for (const header of group.headers) {
      const key = String(header.key || "");
      if (!key) continue;
      if (key.toLowerCase() === "strict-transport-security" && !https) continue;
      seen.add(key.toLowerCase());
      out.push([key, String(header.value)]);
    }
  }
  if (notFound && !seen.has("x-robots-tag")) {
    out.push(["X-Robots-Tag", "noindex"]);
  }
  return out;
}

export function applyHeaders(response, pathname, opts = {}) {
  const headers = new Headers(response.headers);
  for (const [key, value] of headersFor(pathname, opts)) {
    headers.set(key, value);
  }
  const status = response.status;
  const body = status === 204 || status === 205 || status === 304 ? null : response.body;
  return new Response(body, { status, statusText: response.statusText, headers });
}

/** True for a public hostname on HTTPS. Local wrangler dev is not included. */
export function requestIsHttps(url) {
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (host === "localhost" || host === "127.0.0.1" || host === "::1") return false;
  return url.protocol === "https:";
}

export function cronPath(schedule) {
  const hit = (vercel.crons || []).find((item) => item.schedule === schedule);
  return hit?.path || "";
}

export function cronSchedules() {
  return (vercel.crons || []).map((item) => item.schedule);
}
