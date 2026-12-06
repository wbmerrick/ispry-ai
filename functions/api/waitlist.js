// POST /api/waitlist { email, city, source?, website? } → { ok: true }
// "website" is a hidden honeypot field; bots fill it, people do not.
import { allowedOrigin, clean, EMAIL_RE, json, readJson, underDailyCap } from "../../cloudflare/lib.js";
import { normalizeSource } from "../../api/_lib/sources.js";

export async function onRequestPost({ request, env }) {
  if (!allowedOrigin(request, env)) return json({ ok: false, error: "Please use the form on ispry.ai." }, 403);
  const b = await readJson(request);
  if (!b) return json({ ok: false, error: "Please try again." }, 400);
  if (clean(b.website, 200)) return json({ ok: true });
  const email = clean(b.email, 254).toLowerCase();
  const city = clean(b.city, 80);
  if (!EMAIL_RE.test(email)) return json({ ok: false, error: "Please enter a valid email." }, 400);
  if (!env.DB) return json({ ok: false, error: "The waitlist is not switched on yet. Please call or text (731) 415-0724." }, 503);
  if (!(await underDailyCap(env.DB, "waitlist", 2000))) return json({ ok: false, error: "Please try again tomorrow." }, 429);
  await env.DB
    .prepare("insert into waitlist (email, city, source) values (?1, ?2, ?3) on conflict(email) do update set city = excluded.city")
    .bind(email, city, normalizeSource(b.source))
    .run();
  return json({ ok: true });
}

export function onRequest() {
  return json({ ok: false, error: "method_not_allowed" }, 405);
}
