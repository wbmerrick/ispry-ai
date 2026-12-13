// POST /api/spry { messages } → Spry's reply as streamed text (free site, no account).
import { json } from "../../cloudflare/lib.js";
import { handleSpry } from "../../cloudflare/spry.js";

export function onRequestPost({ request, env }) {
  return handleSpry(request, env);
}

// GET /api/spry?check=1 → whether the AI key and database are connected. Never calls the model.
export function onRequestGet({ request, env }) {
  if (new URL(request.url).searchParams.get("check") !== "1") return json({ error: "method_not_allowed" }, 405);
  return json({ ok: true, mode: "guest", ai_key_set: Boolean(env.ANTHROPIC_API_KEY), database: Boolean(env.DB) });
}

export function onRequest() {
  return json({ error: "method_not_allowed" }, 405);
}
