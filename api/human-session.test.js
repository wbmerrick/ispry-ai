import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import spry from "./spry.js";
import {
  HUMAN_COOKIE,
  HUMAN_MAX_MS,
  HUMAN_TTL_MS,
  applyHumanCookie,
  humanSessionSecret,
  humanTokenFromRequest,
  issueHumanSession,
  verifyHumanSession,
} from "./_lib/human-session.js";

const USER = "11111111-1111-4111-8111-111111111111";
const ENV = {
  SPRY_HUMAN_SECRET: "dedicated-human-secret",
  TURNSTILE_SECRET_KEY: "turnstile-secret-value",
  TURNSTILE_SITE_KEY: "site-key",
};
const T0 = 1_700_000_000_000;

function call(handler, req = {}) {
  const headers = { origin: "https://ispry.ai", ...(req.headers || {}) };
  const { headers: _ignored, ...rest } = req;
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      chunks: [],
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      write(chunk) { this.chunks.push(String(chunk)); },
      end(body) {
        if (body != null) this.chunks.push(typeof body === "string" ? body : Buffer.from(body).toString("utf8"));
        const raw = this.chunks.join("");
        const ct = String(this.headers["content-type"] || "");
        let parsed = raw;
        if (ct.includes("json") && raw) {
          try { parsed = JSON.parse(raw); } catch { /* keep text */ }
        }
        resolve({ status: this.statusCode, body: parsed, raw, headers: this.headers });
      },
    };
    Promise.resolve(handler({ method: "POST", url: "/api/spry", ...rest, headers }, res)).catch((err) => {
      resolve({ status: 500, body: String(err), raw: String(err), headers: res.headers });
    });
  });
}

test("the human session is signed, bound to the account, and expires", () => {
  assert.equal(humanSessionSecret({}), "");
  assert.equal(humanSessionSecret({ SPRY_HUMAN_SECRET: "too-short", TURNSTILE_SECRET_KEY: "turnstile-secret-value" }), "turnstile-secret-value");
  assert.equal(humanSessionSecret(ENV), "dedicated-human-secret");

  const token = issueHumanSession(USER, { now: T0, env: ENV });
  assert.ok(token);
  assert.equal(token.includes(USER), false);
  const ok = verifyHumanSession(token, USER, { now: T0 + 1000, env: ENV });
  assert.equal(ok.ok, true);
  assert.equal(ok.refresh, false);

  assert.equal(verifyHumanSession(token, USER, { now: T0 + HUMAN_TTL_MS + 1, env: ENV }).reason, "expired");
  assert.equal(verifyHumanSession(token, "22222222-2222-4222-8222-222222222222", { now: T0 + 1000, env: ENV }).reason, "user");
  assert.equal(verifyHumanSession("", USER, { now: T0, env: ENV }).reason, "missing");
  assert.equal(issueHumanSession("", { now: T0, env: ENV }), "");

  const flipped = token.slice(0, -1) + (token.endsWith("a") ? "b" : "a");
  assert.equal(verifyHumanSession(flipped, USER, { now: T0 + 1000, env: ENV }).reason, "bad_sig");

  const fallback = issueHumanSession(USER, { now: T0, env: { TURNSTILE_SECRET_KEY: "turnstile-secret-value" } });
  assert.equal(verifyHumanSession(fallback, USER, { now: T0, env: ENV }).ok, false);
  assert.equal(verifyHumanSession(fallback, USER, { now: T0, env: { TURNSTILE_SECRET_KEY: "turnstile-secret-value" } }).ok, true);

  const late = issueHumanSession(USER, { now: T0 + HUMAN_MAX_MS - 60_000, iat: T0, env: ENV });
  const lateSession = verifyHumanSession(late, USER, { now: T0 + HUMAN_MAX_MS - 60_000, env: ENV });
  assert.equal(lateSession.ok, true);
  assert.ok(lateSession.exp <= T0 + HUMAN_MAX_MS);
  assert.equal(issueHumanSession(USER, { now: T0 + HUMAN_MAX_MS + 1, iat: T0, env: ENV }), "");
  assert.equal(verifyHumanSession(late, USER, { now: T0 + HUMAN_MAX_MS + 1, env: ENV }).reason, "expired");

  const halfway = verifyHumanSession(token, USER, { now: T0 + HUMAN_TTL_MS / 2 + 1, env: ENV });
  assert.equal(halfway.ok, true);
  assert.equal(halfway.refresh, true);
});

test("the cookie and the header both present the same token", () => {
  const token = issueHumanSession(USER, { now: T0, env: ENV });
  const fromHeader = humanTokenFromRequest({ headers: { "x-spry-human": token } });
  assert.equal(fromHeader, token);
  const fromCookie = humanTokenFromRequest({
    headers: { cookie: `other=1; ${HUMAN_COOKIE}=${encodeURIComponent(token)}` },
  });
  assert.equal(fromCookie, token);

  const res = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
  applyHumanCookie(res, { headers: { host: "ispry.ai", "x-forwarded-proto": "https" } }, USER, { now: T0, env: ENV });
  const cookie = res.headers["Set-Cookie"];
  assert.match(cookie, new RegExp(`^${HUMAN_COOKIE}=`));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Lax/);
  assert.match(cookie, /Path=\/api\/spry/);
  assert.match(cookie, /Secure/);
  assert.equal(cookie.includes(USER), false);

  const local = { headers: {}, setHeader(k, v) { this.headers[k] = v; } };
  applyHumanCookie(local, { headers: { host: "localhost:3000" } }, USER, { now: T0, env: ENV });
  assert.doesNotMatch(local.headers["Set-Cookie"], /Secure/);
});

test("spry verifies Turnstile once, then accepts the session cookie", async () => {
  const prev = {
    TURNSTILE_SITE_KEY: process.env.TURNSTILE_SITE_KEY,
    TURNSTILE_SECRET_KEY: process.env.TURNSTILE_SECRET_KEY,
    SPRY_HUMAN_SECRET: process.env.SPRY_HUMAN_SECRET,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    AI_GATEWAY_API_KEY: process.env.AI_GATEWAY_API_KEY,
    VERCEL_OIDC_TOKEN: process.env.VERCEL_OIDC_TOKEN,
  };
  process.env.TURNSTILE_SITE_KEY = "1x00000000000000000000AA";
  process.env.TURNSTILE_SECRET_KEY = "1x0000000000000000000000000000000AA";
  delete process.env.SPRY_HUMAN_SECRET;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.VERCEL_OIDC_TOKEN;
  process.env.AI_GATEWAY_API_KEY = "gateway-test-key";

  let siteverify = 0;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    if (u.includes("challenges.cloudflare.com")) {
      siteverify += 1;
      const body = String(init?.body || "");
      return new Response(JSON.stringify({ success: body.includes("response=pass-token") }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({
        id: USER,
        email: "ada@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      }), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("ai-gateway.vercel.sh")) {
      const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "How long?\n[OPTIONS: A day | A few days]" } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(payload, { status: 200, headers: { "Content-Type": "text/event-stream" } });
    }
    return new Response("no", { status: 404 });
  };

  const messages = [{
    role: "user",
    content: "Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.\n\nSore throat for two days.",
  }];
  const auth = { authorization: "Bearer " + "x".repeat(40), "x-forwarded-for": "203.0.113.44" };

  function restore(key) {
    if (prev[key] === undefined) delete process.env[key];
    else process.env[key] = prev[key];
  }

  try {
    const emergency = await call(spry, {
      headers: { "x-forwarded-for": "203.0.113.44" },
      body: { messages: [{ role: "user", content: "I have chest pain and I can't breathe" }] },
    });
    assert.equal(emergency.status, 200);
    assert.match(String(emergency.body), /^\[EMERGENCY\]/);
    assert.equal(siteverify, 0);
    assert.equal(emergency.headers["set-cookie"], undefined);

    const blocked = await call(spry, { headers: auth, body: { messages, turnstile_token: "nope" } });
    assert.equal(blocked.status, 403);
    assert.equal(blocked.body.error, "bot_check");
    assert.equal(siteverify, 1);

    const first = await call(spry, { headers: auth, body: { messages, turnstile_token: "pass-token" } });
    assert.equal(first.status, 200);
    assert.match(String(first.body), /How long/);
    assert.equal(siteverify, 2);
    const setCookie = first.headers["set-cookie"];
    assert.match(String(setCookie), /HttpOnly/);
    const cookie = String(setCookie).split(";")[0];

    const second = await call(spry, {
      headers: { ...auth, cookie },
      body: { messages, turnstile_token: "nope" },
    });
    assert.equal(second.status, 200);
    assert.equal(siteverify, 2);

    const third = await call(spry, {
      headers: { ...auth, cookie },
      body: { messages },
    });
    assert.equal(third.status, 200);
    assert.equal(siteverify, 2);

    const expired = issueHumanSession(USER, { now: Date.now() - HUMAN_TTL_MS - 1000 });
    const stale = await call(spry, {
      headers: { ...auth, cookie: `${HUMAN_COOKIE}=${encodeURIComponent(expired)}` },
      body: { messages },
    });
    assert.equal(stale.status, 403);
    assert.equal(stale.body.error, "bot_check");
    assert.equal(siteverify, 2);
  } finally {
    globalThis.fetch = realFetch;
    for (const key of Object.keys(prev)) restore(key);
  }
});

test("the Spry route still rate-limits before the human session, and CSP allows Turnstile", async () => {
  const src = await readFile(path.join(import.meta.dirname, "spry.js"), "utf8");
  const rateAt = src.indexOf("rateLimit(req");
  const sessionAt = src.indexOf("verifyHumanSession(");
  const turnstileAt = src.indexOf("verifyTurnstile(");
  assert.ok(rateAt > 0 && sessionAt > rateAt && turnstileAt > sessionAt);
  const vercel = JSON.parse(await readFile(path.join(import.meta.dirname, "..", "vercel.json"), "utf8"));
  const csp = vercel.headers.find((h) => h.source === "/(.*)").headers.find((h) => h.key === "Content-Security-Policy").value;
  for (const name of ["script-src", "connect-src", "frame-src"]) {
    const part = csp.split(";").map((s) => s.trim()).find((s) => s.startsWith(name));
    assert.match(part, /https:\/\/challenges\.cloudflare\.com/, name);
  }
});
