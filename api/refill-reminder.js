// Daily cron: PHI-free check-in email for patients who opted in and have a
// refill due date of today or yesterday (America/Chicago).
// Vercel sends `Authorization: Bearer ${CRON_SECRET}`. Daily so a Hobby plan,
// which only allows a daily cron, can run it.
// No Origin check: the cron caller does not send one.

import { authorizeCron } from "./_lib/care-status.js";
import { sweepRefillReminders } from "./_lib/refill-reminder.js";

function json(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request, deps = {}) {
  const env = deps.env || process.env;
  const secret = String(env.CRON_SECRET || "");
  if (!secret) return json({ error: "not_configured" }, 503);
  if (!authorizeCron(request.headers.get("authorization"), secret)) {
    return json({ error: "unauthorized" }, 401);
  }
  try {
    const out = await (deps.sweep || sweepRefillReminders)({ env, now: deps.now });
    return json({ ok: true, sent: out.sent || 0 });
  } catch (err) {
    if (err?.reason === "not_configured") return json({ ok: true, sent: 0 });
    console.error("refill-reminder");
    return json({ error: "failed" }, 500);
  }
}

export const POST = GET;
