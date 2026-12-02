// One-click opt-out for the check-in email. The token is 64 hex characters
// and is not an email address. The page does not echo an address.

import { rateLimit } from "./_lib/guard.js";
import { optOutByToken } from "./_lib/refill-reminder.js";

function page(title, lead) {
  return `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex">
<title>${title} - iSpry</title>
<style>
  body{margin:0;background:#07080C;color:#F4F1EA;font:18px/1.5 "IBM Plex Sans",sans-serif}
  main{max-width:560px;margin:0 auto;padding:64px 24px}
  a{color:#D7FF3F}
  p{color:#C8C2B4}
</style>
</head>
<body>
<main>
  <h1>${title}</h1>
  <p>${lead}</p>
  <p><a href="https://ispry.ai/member.html">My care</a></p>
  <p>iSpry is not for emergencies. Call 911, or call or text 988 if you are in crisis.</p>
</main>
</body>
</html>`;
}

const OFF_PAGE = page(
  "Check-in emails are off.",
  "If this link was for an iSpry check-in email, you will not get another one. You can turn it back on from My care after you sign in.",
);
const UNCHANGED_PAGE = page(
  "Check-in emails were not changed.",
  "This link did not turn off check-in emails. You can turn them off from My care after you sign in.",
);
const FAILED_PAGE = page(
  "Check-in emails are still on.",
  "We couldn't turn off check-in emails just now. Open the link again in a few minutes, or turn them off from My care after you sign in.",
);

function html(res, code, body) {
  res.statusCode = code;
  res.setHeader("Content-Type", "text/html; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("X-Robots-Tag", "noindex");
  res.end(body);
}

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

export async function handleOptOut(req, res, deps = {}) {
  if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "GET only" });
  const rl = await rateLimit(req, { name: "refill-opt-out", limit: 20, windowMs: 10 * 60_000 });
  if (!rl.ok) return json(res, 429, { error: "Please wait a few minutes and try again." });
  const token = (String(req.url || "").match(/[?&]token=([a-f0-9]{64})(?:&|$)/) || [])[1] || "";
  if (!token) return html(res, 200, UNCHANGED_PAGE);
  const result = await (deps.optOut || optOutByToken)(token, { env: deps.env });
  if (result?.ok) return html(res, 200, OFF_PAGE);
  if (result?.reason === "unknown" || result?.reason === "bad_token") return html(res, 200, UNCHANGED_PAGE);
  return html(res, 503, FAILED_PAGE);
}

export default function handler(req, res) {
  return handleOptOut(req, res);
}
