// Lambda entry point for the AWS copy of the free site's /api/* (the fast path
// in docs/aws-fast-path.md). CloudFront is the only way in: it adds a secret
// x-origin-verify header, the viewer's address, and the host the viewer used.
// No request or response body is logged here.

import { Buffer } from "node:buffer";
import { allowedOrigin, clean, centralDay, EMAIL_RE, json, readJson } from "../../cloudflare/lib.js";
import { normalizeSource, normalizeStage } from "../../api/_lib/sources.js";
import { handleSpryAws, bedrockModels } from "./spry.js";
import { makeStore } from "./store.js";

const INTEREST = {
  employer: { required: ["name", "organization", "email"], extra: ["organization", "phone", "note"] },
  clinician: { required: ["name", "credential", "email", "states"], extra: ["credential", "specialty", "states", "hours", "phone", "note"] },
};

/** Function URL event → plain request (same shape as aws/lambda.js, without its route table). */
export function requestFromEvent(event) {
  const headers = {};
  for (const [k, v] of Object.entries(event?.headers || {})) headers[String(k).toLowerCase()] = String(v);
  const raw = typeof event?.body === "string" && event.body.length
    ? Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8")
    : Buffer.alloc(0);
  return {
    method: String(event?.requestContext?.http?.method || "GET").toUpperCase(),
    path: String(event?.rawPath || "/"),
    rawQuery: String(event?.rawQueryString || ""),
    headers,
    rawBody: raw,
  };
}

/** "203.0.113.9:51234" or "2001:db8::1:51234" → the address without the port. */
export function viewerIp(headers) {
  const v = String(headers["cloudfront-viewer-address"] || "");
  const i = v.lastIndexOf(":");
  return i > 0 ? v.slice(0, i) : v || "unknown";
}

/** Env for the shared origin check: also allow the CloudFront test address the viewer is on. */
export function originEnv(headers, env) {
  const host = String(headers["x-ispry-viewer-host"] || "").toLowerCase();
  return /^[a-z0-9]+\.cloudfront\.net$/.test(host) ? { ...env, EXTRA_ORIGIN: `https://${host}` } : env;
}

async function waitlist(request, { store }) {
  const b = await readJson(request);
  if (!b) return json({ ok: false, error: "Please try again." }, 400);
  if (clean(b.website, 200)) return json({ ok: true });
  const email = clean(b.email, 254).toLowerCase();
  if (!EMAIL_RE.test(email)) return json({ ok: false, error: "Please enter a valid email." }, 400);
  if ((await store.bump(`cap#waitlist#${centralDay()}`)) > 2000) return json({ ok: false, error: "Please try again tomorrow." }, 429);
  await store.addWaitlist({ email, city: clean(b.city, 80), source: normalizeSource(b.source) });
  return json({ ok: true });
}

async function interest(kind, request, { store }) {
  const b = await readJson(request);
  if (!b) return json({ ok: false, error: "Please try again." }, 400);
  if (clean(b.website, 200)) return json({ ok: true });
  const spec = INTEREST[kind];
  const data = { name: clean(b.name, 120), email: clean(b.email, 160).toLowerCase() };
  for (const k of spec.extra) data[k] = k === "note" ? String(b[k] ?? "").replace(/[<>]/g, "").trim().slice(0, 1500) : clean(b[k], 160);
  if (spec.required.some((k) => !data[k]) || !EMAIL_RE.test(data.email)) {
    return json({ ok: false, error: "Please fill in the required fields and a valid email." }, 400);
  }
  if ((await store.bump(`cap#interest#${centralDay()}`)) > 200) return json({ ok: false, error: "Please try again tomorrow." }, 429);
  const { name, email, ...details } = data;
  await store.addInterest({ kind, name, email, details });
  return json({ ok: true });
}

async function track(request, { store }) {
  const b = await readJson(request);
  const source = normalizeSource(b?.source);
  const stage = normalizeStage(b?.stage);
  if (!source || !stage) return new Response(null, { status: 400 });
  await store.bump(`track#${centralDay()}#${source}#${stage}`, 0);
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

/** route → { METHOD: (request, ctx) => Response }. Same paths as functions/api/. */
export const GUEST_ROUTES = {
  checkout: { GET: () => json({}) },
  spry: {
    POST: (request, ctx) => handleSpryAws(request, ctx),
    GET: (request, { env }) => {
      if (new URL(request.url).searchParams.get("check") !== "1") return json({ error: "method_not_allowed" }, 405);
      return json({ ok: true, mode: "guest", host: "aws", ai_models_set: bedrockModels(env).length > 0, database: Boolean(env.ISPRY_TABLE) });
    },
  },
  waitlist: { POST: waitlist },
  "employer-interest": { POST: (r, c) => interest("employer", r, c) },
  "clinician-interest": { POST: (r, c) => interest("clinician", r, c) },
  track: { POST: track },
};

/** Handle one request. Returns a web Response. */
export async function route(req, { env = process.env, store = makeStore(), invoke } = {}) {
  const h = req.headers;
  if (!env.ORIGIN_VERIFY || h["x-origin-verify"] !== env.ORIGIN_VERIFY) return json({ error: "forbidden" }, 403);
  const m = /^\/api\/([a-z0-9-]+)\/?$/.exec(req.path);
  const methods = m && Object.prototype.hasOwnProperty.call(GUEST_ROUTES, m[1]) ? GUEST_ROUTES[m[1]] : null;
  if (!methods) return json({ error: "not_found" }, 404);
  const fn = methods[req.method];
  if (!fn) return json({ error: "method_not_allowed" }, 405);

  const url = `https://${h["x-ispry-viewer-host"] || "ispry.ai"}${req.path}${req.rawQuery ? `?${req.rawQuery}` : ""}`;
  const headers = { ...h };
  delete headers["x-origin-verify"];
  const init = { method: req.method, headers };
  if (!["GET", "HEAD"].includes(req.method) && req.rawBody.length) init.body = req.rawBody;
  const request = new Request(url, init);

  if (req.method === "POST" && !allowedOrigin(request, originEnv(h, env))) {
    return m[1] === "track" ? new Response(null, { status: 403 }) : json({ ok: false, error: "Please use the form on ispry.ai." }, 403);
  }
  return fn(request, { env, store, ip: viewerIp(h), invoke });
}

/** Write a web Response to a sink { start(status, headers), write(buf), end() }. */
export async function pipe(response, sink) {
  const headers = {};
  response.headers.forEach((v, k) => { headers[k] = v; });
  sink.start(response.status, headers);
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      sink.write(Buffer.from(value));
    }
  }
  sink.end();
}

/** Streaming entry point (Function URL InvokeMode RESPONSE_STREAM). awslambda exists only in Lambda. */
export const streamHandler = typeof globalThis.awslambda === "object"
  ? globalThis.awslambda.streamifyResponse(async (event, responseStream) => {
      let stream = responseStream;
      let response;
      try {
        response = await route(requestFromEvent(event));
      } catch (e) {
        console.error(`guest api error: ${e?.name || "Error"}`);
        response = json({ error: "server_error" }, 500);
      }
      await pipe(response, {
        start(statusCode, headers) {
          stream = globalThis.awslambda.HttpResponseStream.from(responseStream, { statusCode, headers });
        },
        write(b) { stream.write(b); },
        end() { stream.end(); },
      });
    })
  : undefined;
