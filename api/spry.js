// iSpry.ai — Spry AI intake endpoint (Vercel Node function).
// Stateless: conversation content is never stored or logged here.
// Primary: Vercel AI Gateway (Anthropic). No Cloudflare Workers AI fallback.
// Cloudflare signs a HIPAA BAA only on Enterprise, so a visit must never be
// sent to a Cloudflare model. These env vars are ignored (fallback stays off):
// SPRY_CLOUDFLARE_FALLBACK, CLOUDFLARE_API_TOKEN, CF_API_TOKEN, CF_ACCOUNT_ID.

import { createHash } from "node:crypto";
import { SPRY_SYSTEM_PROMPT } from "./_lib/spry-prompt.js";
import { clientIp, normalizeSpryMessages, originAllowed, rateLimit, SPRY_INPUT, visitBasicsGate, applyServerBasics } from "./_lib/guard.js";
import { loadPatientProfile, sessionUser } from "./_lib/session.js";
import { verifyTurnstile, turnstileConfigured } from "./_lib/turnstile.js";
import { applyHumanCookie, humanTokenFromRequest, verifyHumanSession } from "./_lib/human-session.js";
import { consumeDailyCap } from "./_lib/usage.js";
import { alertRouteFailure } from "./_lib/alert.js";
import { redFlagPatientMessage, screenRedFlags, userIntakeText } from "./_lib/red-flags.js";
import { messagesForModel } from "./_lib/chart-facts.js";

export const SPRY_MODELS = [
  "anthropic/claude-sonnet-4.6",
  "anthropic/claude-sonnet-4.5",
  "anthropic/claude-sonnet-4",
];
const MODELS = SPRY_MODELS;

/** Bump when the system prompt's instructions change. The hash below catches an edit that skipped the bump. */
export const SPRY_PROMPT_VERSION = "spry-intake-2026-12-01";
const GATEWAY = "https://ai-gateway.vercel.sh/v1/chat/completions";

/** Shown when the gateway cannot answer. No model names, no clinical detail. */
export const SPRY_UNAVAILABLE_MESSAGE =
  "Spry is briefly unavailable. You can still submit your request, or call (731) 415-0724. If this is an emergency, call 911.";

/**
 * Always false. SPRY_CLOUDFLARE_FALLBACK is documented so it can be removed
 * from Vercel; setting it does not send patient text to Cloudflare.
 */
export function cloudflareFallbackEnabled(env = process.env) {
  void env?.SPRY_CLOUDFLARE_FALLBACK;
  return false;
}

export { SPRY_SYSTEM_PROMPT };

const SYSTEM = SPRY_SYSTEM_PROMPT;

export function spryPromptHash(prompt = SPRY_SYSTEM_PROMPT) {
  return createHash("sha256").update(String(prompt), "utf8").digest("hex");
}

export function allowedSpryModel(id) {
  const clean = String(id || "").trim();
  return SPRY_MODELS.includes(clean) ? clean : SPRY_MODELS[0];
}

/** Non-clinical line stored on the Akute task. Not a diagnosis and not for email. */
export function spryTaskMetaLine(modelId) {
  const model = allowedSpryModel(modelId);
  return `Spry metadata (non-clinical): model ${model}; prompt ${SPRY_PROMPT_VERSION}; prompt_sha256 ${spryPromptHash()}.`;
}

// Same lists the browser uses; duplicated here so the server never relies on the client.
const MEDICAL_EMERGENCY_RE =
  /chest (pain|pressure|tight|hurts)|crushing chest|heart attack|can'?t breathe|cannot breathe|can'?t catch (my )?breath|cannot catch (my )?breath|trouble breathing|difficulty breathing|hard to breathe|breathing (is |feels )?(tight|hard|difficult)|tight breathing|short(ness)? of breath|muffled voice|stroke|face droop|slurred speech|overdose|poison|unconscious|passed out|\b(?:fainted|fainting|faintness)\b|\b(?:feel|feels|feeling|felt|got|gotten|getting|gets|went|become|becomes|became|becoming|turned|turning)\s+faint\b|\b(?:about|going)\s+to\s+faint\b|seizure|severe bleeding|coughing (up )?blood|anaphyla|throat (is )?(closing|swelling)|airway/i;
const CRISIS_RE =
  /suicid|kill myself|end my life|ending it all|self[- ]?harm|want to die|hurt myself|cut myself|homicid|kill (him|her|them|someone|people)|hurt (him|her|them|someone) on purpose/i;
const EMERGENCY_RE = new RegExp(
  "(?:" + MEDICAL_EMERGENCY_RE.source + ")|(?:" + CRISIS_RE.source + ")",
  "i",
);
const NEG_BEFORE =
  /\b(no|not|denies|deny|denied|without|never|negative for|don'?t have|do not have|doesn'?t have|haven'?t had|has not had|have not had)\s+(had\s+)?(a\s+|an\s+|any\s+|really\s+|much\s+)?((\w+[\s,]+){1,4}or\s+)?$/i;

function matchFlags(re, text) {
  const out = [];
  const r = new RegExp(re.source, "gi");
  const s = String(text || "");
  let m;
  while ((m = r.exec(s))) {
    if (!NEG_BEFORE.test(s.slice(Math.max(0, m.index - 40), m.index))) out.push(m[0]);
  }
  return out;
}
function isCrisis(text) {
  return matchFlags(CRISIS_RE, text).length > 0;
}
function isEmergency(text) {
  return matchFlags(EMERGENCY_RE, text).length > 0;
}
function emergencyReply(text) {
  const crisis = isCrisis(text);
  const medical = matchFlags(MEDICAL_EMERGENCY_RE, text);
  if (crisis && !medical.length) {
    return "[EMERGENCY] You mentioned thoughts of harming yourself or others. Please call or text 988 (Suicide & Crisis Lifeline) now. If you are in immediate danger, call 911. Do not wait for an online visit.";
  }
  const named = medical.length
    ? medical
        .map((s) => s.replace(/\s+/g, " ").trim())
        .filter((s, i, a) => a.findIndex((x) => x.toLowerCase() === s.toLowerCase()) === i)
        .slice(0, 4)
        .join(", ")
    : "what you described";
  let msg =
    "[EMERGENCY] These symptoms need emergency care now — especially: " +
    named +
    ". Please call 911 or go to the nearest emergency room. Do not wait for an online visit.";
  if (crisis) {
    msg +=
      " Because you also mentioned thoughts of harming yourself or others, call or text 988 as well.";
  }
  return msg;
}

function cors(res) {
  // Same-origin browser calls only — do not open the credit-burning endpoints to any site.
  res.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type, Authorization");
}

function json(res, status, body) {
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.end(JSON.stringify(body));
}

function safeToken(value, max) {
  return String(value || "").replace(/[^A-Za-z0-9./_-]/g, "").slice(0, max);
}

function logSpryFailure(model, status) {
  const name = safeToken(model, 64) || "gateway";
  const code = safeToken(status, 16) || "error";
  console.error(`spry unavailable: ${name} status=${code}`);
}

async function discardBody(r) {
  try {
    await r?.body?.cancel?.();
  } catch {
    /* never log the body — an error payload can echo the visit */
  }
}

async function completeVercel(messages, model) {
  return fetch(GATEWAY, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN || ""}`,
    },
    body: JSON.stringify({
      model,
      stream: true,
      temperature: 0.4,
      max_tokens: SPRY_INPUT.maxTokens,
      messages: [{ role: "system", content: SYSTEM }, ...messagesForModel(messages)],
    }),
  });
}

async function streamOpenAiSse(r, res) {
  if (!r.body) throw new Error("empty body");
  const reader = r.body.getReader();
  const dec = new TextDecoder();
  let buf = "";
  let wrote = false;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    const parts = buf.split("\n");
    buf = parts.pop() || "";
    for (const line of parts) {
      const t = line.trim();
      if (!t.startsWith("data:")) continue;
      const payload = t.slice(5).trim();
      if (payload === "[DONE]") continue;
      try {
        const j = JSON.parse(payload);
        const delta = j.choices?.[0]?.delta?.content || j.choices?.[0]?.message?.content || "";
        if (delta) {
          res.write(delta);
          wrote = true;
        }
      } catch {
        /* ignore partial JSON */
      }
    }
  }
  return wrote;
}

export default async function handler(req, res) {
  cors(res);
  if (req.method === "OPTIONS") {
    res.statusCode = 204;
    return res.end();
  }

  if (!originAllowed(req)) {
    return json(res, 403, { error: "forbidden_origin" });
  }

  // Config probe only — never spend model tokens on health checks. No session.
  // GET with no Origin is allowed so the uptime check can call this.
  if (req.method === "GET" && (req.query?.check === "1" || String(req.url || "").includes("check=1"))) {
    return json(res, 200, {
      ok: true,
      gateway_configured: Boolean(process.env.AI_GATEWAY_API_KEY || process.env.VERCEL_OIDC_TOKEN),
      cloudflare_fallback_configured: cloudflareFallbackEnabled(),
    });
  }

  if (req.method !== "POST") return json(res, 405, { error: "method_not_allowed" });

  let body = req.body;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return json(res, 400, { error: "bad_json" });
    }
  }
  const messages = normalizeSpryMessages(body?.messages);

  if (!messages.length) return json(res, 400, { error: "empty" });

  // Hard safety net: never depend on the model (or its fallback) to catch emergencies.
  // This reply is canned — no model spend — and does not require an account.
  // The browser shows the same 911/988 screen before it ever calls this route.
  const lastUser = [...messages].reverse().find((m) => m.role === "user");
  if (lastUser && isEmergency(lastUser.content)) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(emergencyReply(lastUser.content));
  }
  // Structured rules, separate from the keyword list above and from the model.
  const redFlags = screenRedFlags(userIntakeText(messages));
  if (redFlags.outcome === "emergency") {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(redFlagPatientMessage(redFlags));
  }

  const rl = await rateLimit(req, { name: "spry", limit: 20, windowMs: 60_000 });
  if (!rl.ok) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    return json(res, 429, { error: "rate_limited" });
  }

  const user = await sessionUser(req);
  if (!user) return json(res, 401, { error: "signed_out" });

  const cap = await consumeDailyCap(user.id, "spry");
  if (!cap.ok) {
    res.setHeader("Retry-After", "3600");
    return json(res, 429, { error: "daily_limit" });
  }

  // Turnstile tokens are single-use. Verify once, then accept a short-lived
  // httpOnly HMAC cookie for later turns. Rate limit and the daily cap above
  // still apply. A valid session is not sent back to Cloudflare.
  if (turnstileConfigured()) {
    const session = verifyHumanSession(humanTokenFromRequest(req), user.id);
    if (session.ok) {
      if (session.refresh) applyHumanCookie(res, req, user.id, { iat: session.iat });
    } else {
      const human = await verifyTurnstile(body?.turnstile_token, clientIp(req));
      if (!human.ok) return json(res, 403, { error: "bot_check" });
      applyHumanCookie(res, req, user.id);
    }
  }

  // When the service role is set, age / sex / Tennessee come from the account
  // row. A client-typed "Visit basics" line cannot override them. A failed
  // read does not fall through to that client line.
  let gated = messages;
  const stored = await loadPatientProfile(user.id);
  if (stored.available && stored.error) {
    return json(res, 503, { error: "account_check" });
  }
  if (stored.available) {
    if (!stored.profile) {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/plain; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      return res.end("Create an iSpry account — age, sex, and Tennessee — before talking with Spry. We cannot continue this intake.");
    }
    gated = applyServerBasics(messages, stored.profile);
  }

  const gate = visitBasicsGate(gated);
  if (!gate.ok) {
    res.statusCode = 200;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "no-store");
    return res.end(gate.reply);
  }

  res.setHeader("Content-Type", "text/plain; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.statusCode = 200;

  // Vercel AI Gateway only. A Cloudflare token in the environment is ignored.
  for (const model of MODELS) {
    try {
      const r = await completeVercel(gated, model);
      if (!r.ok) {
        logSpryFailure(model, r.status);
        await discardBody(r);
        continue;
      }
      res.setHeader("X-Spry-Model", model);
      res.setHeader("Access-Control-Expose-Headers", "X-Spry-Model");
      const wrote = await streamOpenAiSse(r, res);
      if (wrote) return res.end();
      logSpryFailure(model, "empty");
    } catch (e) {
      logSpryFailure(model, e?.name || "Error");
    }
  }

  console.error("spry unavailable: all_models_failed");
  // One ops alert for this 5xx. The message is a fixed code — model error
  // bodies can echo the visit, so they are not logged or emailed.
  await alertRouteFailure(req, { route: "spry", error: new Error("all_models_failed"), status: 502 });
  return json(res, 502, {
    error: "spry_unavailable",
    message: SPRY_UNAVAILABLE_MESSAGE,
  });
}
