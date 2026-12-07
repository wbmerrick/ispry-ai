// AWS Lambda entry point for the iSpry API (phase 1 of docs/aws-migration.md).
//
// Runs the same files in api/ that Vercel runs, unchanged:
//   - Node-style handlers: `export default function handler(req, res)`
//   - Web-style handlers:  `export async function GET/POST(request) -> Response`
//
// Two entry points:
//   handler        buffered Lambda Function URL / API Gateway v2 response
//   streamHandler  response streaming (Function URL InvokeMode RESPONSE_STREAM),
//                  so Spry's reply still appears word by word
// EventBridge Scheduler calls `handler` with { source: "aws.events", ispryPath }
// and gets the same `Authorization: Bearer ${CRON_SECRET}` Vercel cron sends.
//
// Rate-limit IP: CloudFront-Viewer-Address (the viewer IP CloudFront sets and
// overwrites). A client-supplied X-Forwarded-For or X-Real-Ip does not win.
// Function URL calls must carry the secret CloudFront injects
// (X-Ispry-Edge-Secret) when ISPRY_REQUIRE_EDGE_SECRET=1. IAM signing is not
// used: it would replace Authorization and reject POST bodies.
//
// No request or response body is logged here.

import { Buffer } from "node:buffer";
import { timingSafeEqual } from "node:crypto";
import { SCHEDULES } from "./schedules.js";
import { ensureSecrets } from "./secrets.js";

export { SCHEDULES };

/** Route name → module loader. Only these paths exist; anything else is 404. */
export const ROUTES = {
  "akute-webhook": () => import("../api/akute-webhook.js"),
  "auth-config": () => import("../api/auth-config.js"),
  "bot-check": () => import("../api/bot-check.js"),
  checkout: () => import("../api/checkout.js"),
  "clinician-interest": () => import("../api/clinician-interest.js"),
  "employer-interest": () => import("../api/employer-interest.js"),
  handoff: () => import("../api/handoff.js"),
  health: () => import("../api/health.js"),
  "lab-orders": () => import("../api/lab-orders.js"),
  member: () => import("../api/member.js"),
  ops: () => import("../api/ops.js"),
  receipt: () => import("../api/receipt.js"),
  "refill-opt-out": () => import("../api/refill-opt-out.js"),
  "refill-reminder": () => import("../api/refill-reminder.js"),
  review: () => import("../api/review.js"),
  speak: () => import("../api/speak.js"),
  spry: () => import("../api/spry.js"),
  "stale-queue": () => import("../api/stale-queue.js"),
  "stripe-webhook": () => import("../api/stripe-webhook.js"),
  track: () => import("../api/track.js"),
};

const MAX_BODY_BYTES = 1024 * 1024;

/**
 * CloudFront-Viewer-Address is `ip:port` for IPv4 and `[ip]:port` for IPv6.
 * Returns the IP only. Empty when the header is missing or blank.
 */
export function cloudFrontViewerIp(value) {
  const raw = String(value || "").split(",")[0].trim();
  if (!raw) return "";
  if (raw.startsWith("[")) {
    const end = raw.indexOf("]");
    return end > 1 ? raw.slice(1, end) : "";
  }
  const colon = raw.lastIndexOf(":");
  if (colon > 0 && raw.indexOf(":") === colon) return raw.slice(0, colon);
  return raw;
}

export function routeName(path) {
  const m = /^\/api\/([a-z0-9-]+)\/?$/.exec(String(path || ""));
  return m && Object.prototype.hasOwnProperty.call(ROUTES, m[1]) ? m[1] : "";
}

const EDGE_SECRET_HEADER = "x-ispry-edge-secret";

/** True when the header matches the secret. Length mismatches are a miss, not a throw. */
export function edgeSecretMatches(got, expected) {
  const actual = Buffer.from(String(got || ""));
  const want = Buffer.from(String(expected || ""));
  if (want.length === 0 || actual.length !== want.length) return false;
  return timingSafeEqual(actual, want);
}

/**
 * Function URL traffic is checked when ISPRY_REQUIRE_EDGE_SECRET=1.
 * EventBridge schedules call Lambda directly and are not checked.
 * The secret header is removed either way so handlers never see it.
 */
export function prepareRequest(event, env = process.env) {
  const request = requestFromEvent(event, env);
  const required = String(env.ISPRY_REQUIRE_EDGE_SECRET || "") === "1";
  const scheduled = event?.source === "aws.events";
  const denied = required && !scheduled && !edgeSecretMatches(request.headers[EDGE_SECRET_HEADER], env.ISPRY_EDGE_SECRET);
  delete request.headers[EDGE_SECRET_HEADER];
  return { request, denied };
}

function forbiddenResult() {
  return {
    statusCode: 403,
    headers: {
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
    body: Buffer.from(JSON.stringify({ error: "forbidden" })).toString("base64"),
    isBase64Encoded: true,
  };
}

/** Lambda event (Function URL / API Gateway v2, or an EventBridge schedule) → plain request. */
export function requestFromEvent(event, env = process.env) {
  if (event && event.source === "aws.events") {
    const path = String(event.ispryPath || event.detail?.ispryPath || "");
    const headers = { host: "ispry.ai" };
    if (env.CRON_SECRET) headers.authorization = `Bearer ${env.CRON_SECRET}`;
    return { method: "GET", path, rawQuery: "", headers, rawBody: Buffer.alloc(0), sourceIp: "" };
  }
  const http = event?.requestContext?.http || {};
  const headers = {};
  for (const [k, v] of Object.entries(event?.headers || {})) headers[String(k).toLowerCase()] = String(v);
  if (Array.isArray(event?.cookies) && event.cookies.length && !headers.cookie) headers.cookie = event.cookies.join("; ");
  const sourceIp = String(http.sourceIp || "");
  // CloudFront overwrites CloudFront-Viewer-Address. Prefer it over anything
  // the browser sent. Without it, the TCP peer (sourceIp) is the client —
  // not the first X-Forwarded-For hop, which a caller can forge.
  const viewer = cloudFrontViewerIp(headers["cloudfront-viewer-address"]) || sourceIp;
  if (viewer) headers["x-real-ip"] = viewer;
  if (!headers["x-forwarded-for"] && sourceIp) headers["x-forwarded-for"] = sourceIp;
  let rawBody = Buffer.alloc(0);
  if (typeof event?.body === "string" && event.body.length) {
    rawBody = Buffer.from(event.body, event.isBase64Encoded ? "base64" : "utf8");
  }
  return {
    method: String(http.method || event?.httpMethod || "GET").toUpperCase(),
    path: String(event?.rawPath || http.path || event?.path || "/"),
    rawQuery: String(event?.rawQueryString || ""),
    headers,
    rawBody,
    sourceIp,
  };
}

/** Vercel-style parsed body: JSON → object, form → object, else text. Bad JSON stays a string. */
export function parseBody(rawBody, contentType) {
  if (!rawBody || !rawBody.length) return undefined;
  const text = rawBody.toString("utf8");
  const ct = String(contentType || "").toLowerCase();
  if (ct.includes("application/json")) {
    try { return JSON.parse(text); } catch { return text; }
  }
  if (ct.includes("application/x-www-form-urlencoded")) {
    return Object.fromEntries(new URLSearchParams(text));
  }
  return text;
}

/** Response collector with the parts of Node's ServerResponse the handlers use. */
export function makeResponse(sink) {
  const headers = {};
  let started = false;
  const res = {
    statusCode: 200,
    headersSent: false,
    setHeader(k, v) { headers[String(k).toLowerCase()] = Array.isArray(v) ? v.join(", ") : String(v); return res; },
    getHeader(k) { return headers[String(k).toLowerCase()]; },
    removeHeader(k) { delete headers[String(k).toLowerCase()]; },
    status(code) { res.statusCode = code; return res; },
    json(obj) {
      if (!res.getHeader("content-type")) res.setHeader("Content-Type", "application/json; charset=utf-8");
      res.end(JSON.stringify(obj));
      return res;
    },
    send(body) { res.end(body); return res; },
    flushHeaders() { start(); },
    write(chunk) { start(); if (chunk != null) sink.write(toBuf(chunk)); return true; },
    end(chunk) { start(); if (chunk != null && typeof chunk !== "function") sink.write(toBuf(chunk)); sink.end(); },
  };
  function start() {
    if (started) return;
    started = true;
    res.headersSent = true;
    sink.start(res.statusCode, { ...headers });
  }
  return res;
}

function toBuf(chunk) {
  return Buffer.isBuffer(chunk) ? chunk : Buffer.from(typeof chunk === "string" ? chunk : String(chunk));
}

/** Run one request through the api/ module, writing to sink { start(status, headers), write(buf), end() }. */
export async function dispatch(request, sink, opts = {}) {
  const routes = opts.routes || ROUTES;
  const name = routeName(request.path);
  const done = (status, obj) => {
    sink.start(status, { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" });
    sink.write(Buffer.from(JSON.stringify(obj)));
    sink.end();
  };
  if (!name || !routes[name]) return done(404, { error: "not_found" });
  if (request.rawBody.length > MAX_BODY_BYTES) return done(413, { error: "too_large" });

  const mod = await routes[name]();
  const url = request.path + (request.rawQuery ? `?${request.rawQuery}` : "");

  if (typeof mod.default === "function") {
    const req = {
      method: request.method,
      url,
      headers: request.headers,
      query: Object.fromEntries(new URLSearchParams(request.rawQuery)),
      body: parseBody(request.rawBody, request.headers["content-type"]),
      socket: { remoteAddress: request.sourceIp },
    };
    let finished = false;
    const wrapped = {
      start: (s, h) => sink.start(s, h),
      write: (b) => sink.write(b),
      end: () => { if (!finished) { finished = true; sink.end(); } },
    };
    const res = makeResponse(wrapped);
    await mod.default(req, res);
    if (!finished) res.end();
    return;
  }

  const fn = mod[request.method];
  if (typeof fn !== "function") return done(405, { error: "method_not_allowed" });
  const host = request.headers.host || "ispry.ai";
  const init = { method: request.method, headers: request.headers };
  if (!["GET", "HEAD"].includes(request.method) && request.rawBody.length) init.body = request.rawBody;
  const response = await fn(new Request(`https://${host}${url}`, init));
  const outHeaders = {};
  response.headers.forEach((v, k) => { outHeaders[k] = v; });
  sink.start(response.status, outHeaders);
  if (response.body) {
    const reader = response.body.getReader();
    for (;;) {
      const { done: end, value } = await reader.read();
      if (end) break;
      sink.write(Buffer.from(value));
    }
  }
  sink.end();
}

/** Buffered entry point. */
export async function handler(event, context, opts = {}) {
  const env = opts.env || process.env;
  if (!opts.skipSecrets) await ensureSecrets(env);
  const prepared = prepareRequest(event, env);
  if (prepared.denied) return forbiddenResult();
  const chunks = [];
  let status = 200;
  let headers = {};
  await dispatch(prepared.request, {
    start(s, h) { status = s; headers = h; },
    write(b) { chunks.push(b); },
    end() {},
  }, opts);
  const body = Buffer.concat(chunks);
  const cookies = headers["set-cookie"] ? [headers["set-cookie"]] : undefined;
  delete headers["set-cookie"];
  return {
    statusCode: status,
    headers,
    ...(cookies ? { cookies } : {}),
    body: body.toString("base64"),
    isBase64Encoded: true,
  };
}

/** Streaming entry point (Lambda's awslambda global exists only inside Lambda). */
// The AWS SDK stubs globalThis.awslambda as {} outside Lambda. Only wrap when
// the runtime actually provided streamifyResponse.
export const streamHandler = typeof globalThis.awslambda?.streamifyResponse === "function"
  ? globalThis.awslambda.streamifyResponse(async (event, responseStream) => {
      await ensureSecrets();
      const prepared = prepareRequest(event);
      if (prepared.denied) {
        const denied = forbiddenResult();
        const stream = globalThis.awslambda.HttpResponseStream.from(responseStream, {
          statusCode: denied.statusCode,
          headers: denied.headers,
        });
        stream.write(Buffer.from(denied.body, "base64"));
        stream.end();
        return;
      }
      let stream = responseStream;
      await dispatch(prepared.request, {
        start(statusCode, headers) {
          stream = globalThis.awslambda.HttpResponseStream.from(responseStream, { statusCode, headers });
        },
        write(b) { stream.write(b); },
        end() { stream.end(); },
      });
    })
  : undefined;
