// Public liveness probe for an external uptime monitor (UptimeRobot or the
// GitHub Actions check). No Origin check: those monitors do not send one.
// Booleans only — never secret values, emails, or patient information.

import { supabaseConfig } from "./auth-config.js";
import { labOrdersReady } from "./_lib/lab-orders.js";
import { practiceIds } from "./_lib/receipt.js";
import { turnstileConfigured } from "./_lib/turnstile.js";
import { medHistoryEnabled } from "./_lib/med-history.js";

export function healthBody(env = process.env) {
  const { url, anon } = supabaseConfig();
  const set = (name) => Boolean(String(env[name] || "").trim());
  const practice = practiceIds(env);
  return {
    status: "ok",
    supabase: Boolean(url && anon),
    supabase_service_role: set("SUPABASE_SERVICE_ROLE_KEY"),
    stripe_webhook_secret: set("STRIPE_WEBHOOK_SECRET"),
    stripe_secret_key: set("STRIPE_SECRET_KEY"),
    resend: set("RESEND_API_KEY") && set("NOTIFY_TO"),
    turnstile: turnstileConfigured(env),
    akute: set("AKUTE_API_KEY"),
    akute_med_history: medHistoryEnabled(env),
    cron_secret: set("CRON_SECRET"),
    akute_webhook_secret: set("AKUTE_WEBHOOK_SECRET") || set("AKUTE_MEDICATION_WEBHOOK_SECRET") || set("AKUTE_LAB_WEBHOOK_SECRET"),
    lab_orders: labOrdersReady(env),
    practice_tax_id: Boolean(practice.taxId),
    practice_npi: Boolean(practice.npi),
  };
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
