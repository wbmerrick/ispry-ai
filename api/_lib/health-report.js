// Liveness fields shared by the Vercel function and the Cloudflare Pages
// function. Booleans and missing setting names only. Never a secret value,
// an email, or a patient identifier.

import { supabaseConfig } from "../auth-config.js";
import { practiceIds } from "./receipt.js";
import { turnstileConfigured } from "./turnstile.js";

const SECRET_NAME = /^[A-Z][A-Z0-9_]{1,60}$/;

function present(env, name) {
  return Boolean(String(env?.[name] || "").trim());
}

function addMissing(names, env, name) {
  if (!present(env, name) && SECRET_NAME.test(name) && !names.includes(name)) names.push(name);
}

/**
 * @param {Record<string, string>} [env]
 * @param {{ labOrders?: boolean }} [opts]
 */
export function healthReport(env = process.env, opts = {}) {
  const { url, anon } = supabaseConfig(env);
  const practice = practiceIds(env);
  const webhook =
    present(env, "AKUTE_WEBHOOK_SECRET") ||
    present(env, "AKUTE_MEDICATION_WEBHOOK_SECRET") ||
    present(env, "AKUTE_LAB_WEBHOOK_SECRET");
  const labOrders = typeof opts.labOrders === "boolean" ? opts.labOrders : false;
  const body = {
    status: "ok",
    supabase: Boolean(url && anon),
    supabase_service_role: present(env, "SUPABASE_SERVICE_ROLE_KEY"),
    stripe_webhook_secret: present(env, "STRIPE_WEBHOOK_SECRET"),
    stripe_secret_key: present(env, "STRIPE_SECRET_KEY"),
    resend: present(env, "RESEND_API_KEY") && present(env, "NOTIFY_TO"),
    turnstile: turnstileConfigured(env),
    akute: present(env, "AKUTE_API_KEY"),
    akute_med_history: String(env?.AKUTE_MED_HISTORY ?? "").trim() === "1",
    cron_secret: present(env, "CRON_SECRET"),
    akute_webhook_secret: webhook,
    lab_orders: labOrders,
    practice_tax_id: Boolean(practice.taxId),
    practice_npi: Boolean(practice.npi),
  };
  const unconfigured = [];
  if (!body.supabase_service_role) addMissing(unconfigured, env, "SUPABASE_SERVICE_ROLE_KEY");
  if (!body.stripe_webhook_secret) addMissing(unconfigured, env, "STRIPE_WEBHOOK_SECRET");
  if (!body.stripe_secret_key) addMissing(unconfigured, env, "STRIPE_SECRET_KEY");
  if (!body.resend) {
    addMissing(unconfigured, env, "RESEND_API_KEY");
    addMissing(unconfigured, env, "NOTIFY_TO");
  }
  if (!body.turnstile) {
    addMissing(unconfigured, env, "TURNSTILE_SITE_KEY");
    addMissing(unconfigured, env, "TURNSTILE_SECRET_KEY");
  }
  if (!body.akute) addMissing(unconfigured, env, "AKUTE_API_KEY");
  if (!body.cron_secret) addMissing(unconfigured, env, "CRON_SECRET");
  if (!body.akute_webhook_secret) addMissing(unconfigured, env, "AKUTE_WEBHOOK_SECRET");
  if (!body.practice_tax_id) addMissing(unconfigured, env, "PRACTICE_TAX_ID");
  if (!body.practice_npi) addMissing(unconfigured, env, "PRACTICE_NPI");
  if (!present(env, "AI_GATEWAY_API_KEY")) addMissing(unconfigured, env, "AI_GATEWAY_API_KEY");
  body.unconfigured = unconfigured;
  return body;
}
