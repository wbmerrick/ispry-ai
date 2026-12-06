// Shared handler for the employer and clinician inquiry forms on the free site.
import { allowedOrigin, clean, EMAIL_RE, json, readJson, underDailyCap } from "./lib.js";

const FIELDS = {
  employer: { required: ["name", "organization", "email"], extra: ["organization", "phone", "note"] },
  clinician: { required: ["name", "credential", "email", "states"], extra: ["credential", "specialty", "states", "hours", "phone", "note"] },
};

export async function handleInterest(kind, { request, env }) {
  if (request.method !== "POST") return json({ ok: false, error: "method_not_allowed" }, 405);
  if (!allowedOrigin(request, env)) return json({ ok: false, error: "Please use the form on ispry.ai." }, 403);
  const b = await readJson(request);
  if (!b) return json({ ok: false, error: "Please try again." }, 400);
  if (clean(b.website, 200)) return json({ ok: true });
  const spec = FIELDS[kind];
  const data = { name: clean(b.name, 120), email: clean(b.email, 160).toLowerCase() };
  for (const k of spec.extra) data[k] = k === "note" ? String(b[k] ?? "").replace(/[<>]/g, "").trim().slice(0, 1500) : clean(b[k], 160);
  if (spec.required.some((k) => !data[k]) || !EMAIL_RE.test(data.email)) {
    return json({ ok: false, error: "Please fill in the required fields and a valid email." }, 400);
  }
  if (!env.DB) return json({ ok: false, error: "Please call or text the practice at (731) 415-0724." }, 503);
  if (!(await underDailyCap(env.DB, "interest", 200))) return json({ ok: false, error: "Please try again tomorrow." }, 429);
  const { name, email, ...details } = data;
  await env.DB
    .prepare("insert into interest (kind, name, email, details) values (?1, ?2, ?3, ?4)")
    .bind(kind, name, email, JSON.stringify(details))
    .run();
  return json({ ok: true });
}
