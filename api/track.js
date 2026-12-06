// POST /api/track { source, stage } — counts one funnel step for a tracked link.
// Counts only: nothing about the visitor is stored. Always answers 204 for a
// well-formed request so a tracking failure never affects the page.

import { originAllowed, rateLimit } from "./_lib/guard.js";
import { bumpSource, normalizeSource, normalizeStage } from "./_lib/attribution.js";

function done(res, code) {
  res.statusCode = code;
  res.setHeader("Cache-Control", "no-store");
  res.end();
}

export async function handleTrack(req, res, deps = {}) {
  if (req.method !== "POST") return done(res, 405);
  if (!String(req.headers.origin || "").trim() || !originAllowed(req)) return done(res, 403);
  const rl = await (deps.rateLimit || rateLimit)(req, { name: "track", limit: 40, windowMs: 10 * 60_000 });
  if (!rl.ok) return done(res, 429);

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = null; } }
  const source = normalizeSource(b?.source);
  const stage = normalizeStage(b?.stage);
  if (!source || !stage) return done(res, 400);

  await (deps.bump || bumpSource)(source, stage, { env: deps.env, fetchImpl: deps.fetchImpl });
  return done(res, 204);
}

export default function handler(req, res) {
  return handleTrack(req, res);
}
