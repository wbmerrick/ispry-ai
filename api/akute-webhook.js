// Akute → patient status mail.
// Tasks (update) mark a request reviewed or closed. Medications (update) with
// status sent, verified, or filled mean a prescription reached the pharmacy.
// Diagnostic reports mark a lab order's results available. Order and order
// request events update that order's status. The email is a fixed sentence
// and a sign-in link. Drug names, lab values, and task text are never copied
// into the email or the response.
//
// Signature: x-akute-signature HMAC-SHA256 over `${t}.${rawBody}` using
// AKUTE_WEBHOOK_SECRET. AKUTE_MEDICATION_WEBHOOK_SECRET and
// AKUTE_LAB_WEBHOOK_SECRET are checked too when those webhooks use their own
// secret. No Origin check: Akute does not send one.

import { applyAkuteEvent } from "./_lib/care-flow.js";
import { akuteWebhookSecrets, verifyAkuteSignature } from "./_lib/care-status.js";
import { applyLabEvent, planLabEvent } from "./_lib/lab-orders.js";

const MAX_BODY = 262144;

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export function GET() {
  return json({
    ok: true,
    webhook_secret_configured: akuteWebhookSecrets().length > 0,
  });
}

export async function POST(request, deps = {}) {
  const env = deps.env || process.env;
  const secrets = akuteWebhookSecrets(env);
  if (!secrets.length) return json({ error: "not_configured" }, 503);

  const raw = await request.text();
  if (raw.length > MAX_BODY) return json({ error: "too_large" }, 413);
  const header = request.headers.get("x-akute-signature");
  const nowSec = deps.nowSec ?? Math.floor(Date.now() / 1000);
  const check = secrets.some((secret) => verifyAkuteSignature(raw, header, secret, nowSec).ok);
  if (!check) {
    const reason = verifyAkuteSignature(raw, header, secrets[0], nowSec).reason;
    return json({ error: "bad_signature", reason }, 400);
  }

  let event;
  try { event = JSON.parse(raw); } catch { return json({ error: "bad_json" }, 400); }

  try {
    const labPlan = planLabEvent(event);
    const out = labPlan.ignore
      ? await (deps.apply || applyAkuteEvent)(event, deps.applyOpts)
      : await (deps.applyLab || applyLabEvent)(event, {
          env,
          fetchImpl: deps.fetchImpl,
          ...(deps.applyLabOpts || {}),
        });
    if (out?.retry) return json({ error: "retry" }, 500);
    const body = { ok: true };
    if (out?.ignored) body.ignored = out.ignored;
    if (out?.duplicate) body.duplicate = true;
    if (out?.results) body.results = true;
    if (out?.status && /^[a-z_]{1,40}$/.test(out.status)) body.status = out.status;
    return json(body);
  } catch {
    console.error("akute-webhook");
    return json({ error: "failed" }, 500);
  }
}
