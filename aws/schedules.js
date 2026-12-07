// EventBridge Scheduler expressions taken from vercel.json crons.
// vercel.json stays the schedule list. Vercel and Cloudflare keep using it too.

import vercel from "../vercel.json" with { type: "json" };

/** Five-field cron (Vercel, UTC) → EventBridge Scheduler cron(). */
export function toEventBridgeCron(expr) {
  const parts = String(expr || "").trim().split(/\s+/);
  if (parts.length !== 5) throw new Error("vercel cron must have 5 fields");
  let [min, hour, dom, mon, dow] = parts;
  if (min.startsWith("*/")) min = `0/${min.slice(2)}`;
  if (dom === "*" && dow === "*") dow = "?";
  else if (dom === "*") dom = "?";
  else if (dow === "*") dow = "?";
  return `cron(${min} ${hour} ${dom} ${mon} ${dow} *)`;
}

export const SCHEDULES = (vercel.crons || []).map((item) => ({
  path: item.path,
  schedule: item.schedule,
  cron: toEventBridgeCron(item.schedule),
}));
