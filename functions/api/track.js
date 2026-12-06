// POST /api/track { source, stage } → 204. Same counts as the main site's /api/track.
import { allowedOrigin, centralDay, readJson } from "../../cloudflare/lib.js";
import { normalizeSource, normalizeStage } from "../../api/_lib/sources.js";

export async function onRequestPost({ request, env }) {
  if (!allowedOrigin(request, env)) return new Response(null, { status: 403 });
  const b = await readJson(request);
  const source = normalizeSource(b?.source);
  const stage = normalizeStage(b?.stage);
  if (!source || !stage) return new Response(null, { status: 400 });
  if (env.DB) {
    await env.DB
      .prepare("insert into source_daily (day, source, stage, count) values (?1, ?2, ?3, 1) on conflict(day, source, stage) do update set count = min(count + 1, 1000000)")
      .bind(centralDay(), source, stage)
      .run();
  }
  return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
}

export function onRequest() {
  return new Response(null, { status: 405 });
}
