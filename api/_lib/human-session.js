// Short-lived proof that this signed-in patient already passed Turnstile.
// Turnstile tokens are single-use, so /api/spry checks Cloudflare once and then
// accepts this HMAC cookie for the rest of the visit. The cookie is not a
// login and carries no name, email, or chart text — only a hash bound to the
// account id, an expiry, and a signature.
//
// Signing key: optional SPRY_HUMAN_SECRET, otherwise TURNSTILE_SECRET_KEY
// (already required for the bot check). No new env var is required.

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

export const HUMAN_COOKIE = "ispry_human";
/** Idle lifetime. A quiet tab must pass Turnstile again after this. */
export const HUMAN_TTL_MS = 2 * 60 * 60 * 1000;
/** Absolute cap from the first successful check, even if the chat stays active. */
export const HUMAN_MAX_MS = 4 * 60 * 60 * 1000;
const MAX_TOKEN = 2000;

export function humanSessionSecret(env = process.env) {
  const dedicated = String(env.SPRY_HUMAN_SECRET || "").trim();
  if (dedicated.length >= 16) return dedicated;
  const turnstile = String(env.TURNSTILE_SECRET_KEY || "").trim();
  if (turnstile.length >= 16) return turnstile;
  return "";
}

function userBind(userId) {
  return createHash("sha256").update(String(userId || "")).digest("hex").slice(0, 32);
}

function signBody(body, secret) {
  return createHmac("sha256", secret).update(body).digest("base64url");
}

function safeEqual(a, b) {
  const ab = Buffer.from(String(a));
  const bb = Buffer.from(String(b));
  if (ab.length !== bb.length || ab.length === 0) return false;
  return timingSafeEqual(ab, bb);
}

/**
 * @returns {string} token, or "" when it cannot be issued
 */
export function issueHumanSession(userId, opts = {}) {
  const env = opts.env || process.env;
  const secret = humanSessionSecret(env);
  const id = String(userId || "").trim();
  if (!secret || !id) return "";
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const iat = Number.isFinite(opts.iat) ? opts.iat : now;
  const ttl = Number.isFinite(opts.ttlMs) ? opts.ttlMs : HUMAN_TTL_MS;
  const max = Number.isFinite(opts.maxMs) ? opts.maxMs : HUMAN_MAX_MS;
  let exp = now + ttl;
  const cap = iat + max;
  if (exp > cap) exp = cap;
  if (!(exp > now)) return "";
  const payload = { v: 1, u: userBind(id), iat, exp };
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${body}.${signBody(body, secret)}`;
}

function decodePayload(token, secret) {
  const raw = String(token || "");
  if (!raw || raw.length > MAX_TOKEN) return null;
  const dot = raw.indexOf(".");
  if (dot <= 0 || raw.indexOf(".", dot + 1) !== -1) return null;
  const body = raw.slice(0, dot);
  const sig = raw.slice(dot + 1);
  if (!safeEqual(sig, signBody(body, secret))) return null;
  try {
    const json = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
    if (!json || json.v !== 1) return null;
    if (typeof json.u !== "string" || typeof json.iat !== "number" || typeof json.exp !== "number") return null;
    return json;
  } catch {
    return null;
  }
}

/**
 * @returns {{ ok: true, iat: number, exp: number, refresh: boolean } | { ok: false, reason: string }}
 */
export function verifyHumanSession(token, userId, opts = {}) {
  const env = opts.env || process.env;
  const secret = humanSessionSecret(env);
  const id = String(userId || "").trim();
  if (!secret || !id) return { ok: false, reason: "missing" };
  if (!String(token || "").trim()) return { ok: false, reason: "missing" };
  const parsed = decodePayload(token, secret);
  if (!parsed) return { ok: false, reason: "bad_sig" };
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  if (parsed.iat > now + 60_000) return { ok: false, reason: "bad_sig" };
  if (parsed.exp - parsed.iat > HUMAN_MAX_MS + 60_000) return { ok: false, reason: "expired" };
  if (now - parsed.iat > HUMAN_MAX_MS) return { ok: false, reason: "expired" };
  if (!(parsed.exp > now)) return { ok: false, reason: "expired" };
  if (!safeEqual(parsed.u, userBind(id))) return { ok: false, reason: "user" };
  const refresh = parsed.exp - now < HUMAN_TTL_MS / 2;
  return { ok: true, iat: parsed.iat, exp: parsed.exp, refresh };
}

export function humanTokenFromRequest(req) {
  const header = String(req?.headers?.["x-spry-human"] || "").trim();
  if (header) return header.slice(0, MAX_TOKEN);
  const cookie = String(req?.headers?.cookie || "");
  const match = cookie.match(new RegExp(`(?:^|;\\s*)${HUMAN_COOKIE}=([^;]+)`));
  if (!match) return "";
  try {
    return decodeURIComponent(match[1]).trim().slice(0, MAX_TOKEN);
  } catch {
    return "";
  }
}

export function cookieSecure(req) {
  const proto = String(req?.headers?.["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
  if (proto === "http") return false;
  if (proto === "https") return true;
  const host = String(req?.headers?.host || "");
  if (/^(localhost|127\.0\.0\.1)(?::\d+)?$/i.test(host)) return false;
  return true;
}

export function humanCookieHeader(token, { maxAgeSec, secure }) {
  const age = Math.max(1, Math.floor(Number(maxAgeSec) || 1));
  const parts = [
    `${HUMAN_COOKIE}=${encodeURIComponent(token)}`,
    "HttpOnly",
    "SameSite=Lax",
    "Path=/api/spry",
    `Max-Age=${age}`,
  ];
  if (secure) parts.push("Secure");
  return parts.join("; ");
}

/** Set the httpOnly session cookie. Returns the token, or "" if it could not be signed. */
export function applyHumanCookie(res, req, userId, opts = {}) {
  const now = Number.isFinite(opts.now) ? opts.now : Date.now();
  const token = issueHumanSession(userId, { ...opts, now });
  if (!token) return "";
  const session = verifyHumanSession(token, userId, { ...opts, now });
  if (!session.ok) return "";
  const maxAgeSec = Math.max(1, Math.ceil((session.exp - now) / 1000));
  res.setHeader("Set-Cookie", humanCookieHeader(token, { maxAgeSec, secure: cookieSecure(req) }));
  return token;
}
