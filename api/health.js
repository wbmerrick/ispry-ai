// Public liveness probe for an external uptime monitor (UptimeRobot or the
// GitHub Actions check). No Origin check: those monitors do not send one.
// Booleans, plus the names of settings that are missing. Never secret values, emails, or patient information.

import { labOrdersReady } from "./_lib/lab-orders.js";
import { healthReport } from "./_lib/health-report.js";

export function healthBody(env = process.env) {
  return healthReport(env, { labOrders: labOrdersReady(env) });
}

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "HEAD") return json(res, 405, { error: "GET only" });
  return json(res, 200, healthBody());
}
