// Routes a Fetch event to the existing api/ handlers.
// Node-style routes export default handler(req, res).
// Web-style routes export GET/POST(request) and return a Response.
// Neither style is rewritten.

import { invokeNodeHandler, applyProcessEnv } from "./node-adapter.js";
import { applyHeaders, cronPath, redirectFor, requestIsHttps } from "./vercel-config.js";

import * as akuteWebhook from "../api/akute-webhook.js";
import * as refillReminder from "../api/refill-reminder.js";
import * as staleQueue from "../api/stale-queue.js";
import * as stripeWebhook from "../api/stripe-webhook.js";
import health from "../api/health.js";
import spry from "../api/spry.js";
import speak from "../api/speak.js";
import handoff from "../api/handoff.js";
import checkout from "../api/checkout.js";
import authConfig from "../api/auth-config.js";
import clinicianInterest from "../api/clinician-interest.js";
import member from "../api/member.js";
import review from "../api/review.js";
import labOrders from "../api/lab-orders.js";
import botCheck from "../api/bot-check.js";
import employerInterest from "../api/employer-interest.js";
import ops from "../api/ops.js";
import refillOptOut from "../api/refill-opt-out.js";
import receipt from "../api/receipt.js";
import track from "../api/track.js";

const nodeHandlers = {
  health,
  spry,
  speak,
  handoff,
  checkout,
  "auth-config": authConfig,
  "clinician-interest": clinicianInterest,
  member,
  review,
  "lab-orders": labOrders,
  "bot-check": botCheck,
  "employer-interest": employerInterest,
  ops,
  "refill-opt-out": refillOptOut,
  receipt,
  track,
};

const webHandlers = {
  "akute-webhook": akuteWebhook,
  "refill-reminder": refillReminder,
  "stale-queue": staleQueue,
  "stripe-webhook": stripeWebhook,
};

export const nodeRouteNames = Object.keys(nodeHandlers);
export const webRouteNames = Object.keys(webHandlers);

function jsonResponse(status, obj) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store" },
  });
}

export function apiRouteName(pathname) {
  if (!pathname.startsWith("/api/")) return "";
  let rest = pathname.slice("/api/".length);
  if (rest.endsWith("/")) rest = rest.slice(0, -1);
  if (!rest || rest.includes("/") || rest.includes(".")) return "";
  if (!/^[a-z0-9-]+$/.test(rest)) return "";
  return rest;
}

export async function dispatchApi(request) {
  const name = apiRouteName(new URL(request.url).pathname);
  if (!name) return jsonResponse(404, { error: "not_found" });
  const web = webHandlers[name];
  if (web) {
    const fn = web[request.method.toUpperCase()];
    if (typeof fn !== "function") return jsonResponse(405, { error: "method_not_allowed" });
    return fn(request);
  }
  const handler = nodeHandlers[name];
  if (typeof handler !== "function") return jsonResponse(404, { error: "not_found" });
  return invokeNodeHandler(handler, request);
}

function assetRequest(request) {
  const url = new URL(request.url);
  if (url.pathname === "/") url.pathname = "/index.html";
  return new Request(url, request);
}

export async function handleFetch(request, env) {
  applyProcessEnv(env);
  const url = new URL(request.url);
  const https = requestIsHttps(url);
  const redirect = redirectFor(url.pathname, url.search);
  if (redirect) {
    return applyHeaders(new Response(null, {
      status: redirect.status,
      headers: { Location: redirect.location },
    }), url.pathname, { https });
  }

  if (apiRouteName(url.pathname)) {
    const response = await dispatchApi(request);
    return applyHeaders(response, url.pathname, { https });
  }

  if (typeof env?.ASSETS?.fetch !== "function") {
    return applyHeaders(jsonResponse(404, { error: "not_found" }), url.pathname, { https, notFound: true });
  }
  const asset = await env.ASSETS.fetch(assetRequest(request));
  return applyHeaders(asset, url.pathname, { https, notFound: asset.status === 404 });
}

/**
 * Cloudflare cron does not send Vercel's Authorization header. This adds
 * `Bearer CRON_SECRET` and calls the same route vercel.json names.
 */
export function cronRequest(schedule, env) {
  const path = cronPath(schedule);
  if (!path) return null;
  const secret = String(env?.CRON_SECRET || process.env.CRON_SECRET || "");
  const headers = new Headers();
  if (secret) headers.set("authorization", `Bearer ${secret}`);
  return new Request(`https://ispry.ai${path}`, { method: "GET", headers });
}

export async function handleScheduled(controller, env) {
  applyProcessEnv(env);
  const request = cronRequest(controller?.cron, env);
  if (!request) {
    console.error(JSON.stringify({ cron: "unmapped" }));
    throw new Error("cron_unmapped");
  }
  const response = await dispatchApi(request);
  if (!response.ok) {
    console.error(JSON.stringify({ cron: controller.cron, status: response.status }));
    throw new Error("cron_failed");
  }
  return response;
}
