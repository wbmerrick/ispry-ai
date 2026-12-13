// Spry chat for the free Cloudflare site: POST /api/spry { messages } → streamed text.
// Full intake (same rules as the main site), no account. The patient copies
// Spry's summary into the patient portal (Akute) when booking. Stateless: the
// conversation is never stored or logged. D1 keeps only daily turn counts (a hashed IP, no content) so
// a bot cannot run up the AI bill.
// The model is Anthropic's API, called directly with ANTHROPIC_API_KEY. No
// Cloudflare model is ever used.

import { allowedOrigin, centralDay, json, readJsonLimit } from "./lib.js";
import { redFlagPatientMessage, screenRedFlags, userIntakeText } from "../api/_lib/red-flags.js";
import { SPRY_GUEST_PROMPT } from "./spry-prompt.js";

export const PREVIEW_MODELS = ["claude-sonnet-5-5", "claude-sonnet-4-6"];
export const PREVIEW_LIMITS = { maxMessages: 70, maxUserChars: 1500, maxAssistantChars: 6000, maxTokens: 1600 };
const ANTHROPIC_URL = "https://api.anthropic.com/v1/messages";

export const SPRY_PREVIEW_UNAVAILABLE =
  "Spry is briefly unavailable. Please try again in a minute, or call or text (731) 415-0724. If this is an emergency, call 911.";

/** Keep user/assistant strings only, trim lengths, start with the patient, and alternate roles. */
export function normalizePreviewMessages(raw) {
  const L = PREVIEW_LIMITS;
  const list = (Array.isArray(raw) ? raw : [])
    .filter((m) => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map((m) => ({
      role: m.role,
      content: m.content.replace(/\u0000/g, "").trim().slice(0, m.role === "user" ? L.maxUserChars : L.maxAssistantChars),
    }))
    .filter((m) => m.content)
    .slice(-L.maxMessages);
  while (list.length && list[0].role !== "user") list.shift();
  const out = [];
  for (const m of list) {
    const prev = out[out.length - 1];
    if (prev && prev.role === m.role) prev.content = `${prev.content}\n\n${m.content}`;
    else out.push({ ...m });
  }
  return out;
}

function text(body, status = 200) {
  return new Response(body, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

const USAGE_TABLE =
  "create table if not exists spry_usage (day text not null, bucket text not null, count integer not null default 0, primary key (day, bucket))";
let usageReady = null;

/** Count one turn for this IP and for the whole site. False when either daily cap is reached. */
export async function countTurn(db, ip, env = {}) {
  // Creates the counts table on first use, so no manual D1 step is needed.
  if (!usageReady) usageReady = db.prepare(USAGE_TABLE).run().catch((e) => { usageReady = null; throw e; });
  await usageReady;
  const day = centralDay();
  const perIp = Number(env.SPRY_DAILY_PER_IP) || 120;
  const total = Number(env.SPRY_DAILY_TOTAL) || 3000;
  const ipKey = `ip:${(await sha256Hex(`${day}|${ip}|${env.SPRY_IP_SALT || "ispry"}`)).slice(0, 24)}`;
  const upsert = "insert into spry_usage (day, bucket, count) values (?1, ?2, 1) on conflict(day, bucket) do update set count = count + 1 returning count";
  const ipRow = await db.prepare(upsert).bind(day, ipKey).first();
  if (Number(ipRow?.count || 0) > perIp) return false;
  const allRow = await db.prepare(upsert).bind(day, "all").first();
  return Number(allRow?.count || 0) <= total;
}

/** Marks a reply that stopped early (an in-stream error, or no message_stop). The browser drops it. */
export const SPRY_INCOMPLETE = "[SPRY_INCOMPLETE]";

/** Anthropic SSE → plain text chunks for the browser. */
export function anthropicTextStream(body) {
  const dec = new TextDecoder();
  const enc = new TextEncoder();
  let buf = "";
  let stopped = false;
  let failed = false;
  return body.pipeThrough(
    new TransformStream({
      transform(chunk, controller) {
        buf += dec.decode(chunk, { stream: true });
        const lines = buf.split("\n");
        buf = lines.pop() || "";
        for (const line of lines) {
          const t = line.trim();
          if (!t.startsWith("data:")) continue;
          try {
            const j = JSON.parse(t.slice(5).trim());
            if (j.type === "content_block_delta" && j.delta?.type === "text_delta" && j.delta.text) {
              if (!failed) controller.enqueue(enc.encode(j.delta.text));
            } else if (j.type === "message_stop") {
              stopped = true;
            } else if (j.type === "error" && !failed) {
              // Type only: an error body can echo what the patient typed.
              failed = true;
              console.error(`spry preview stream error: ${String(j.error?.type || "unknown").slice(0, 40)}`);
              controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
            }
          } catch {
            /* partial or non-JSON line */
          }
        }
      },
      flush(controller) {
        if (!stopped && !failed) controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
      },
    }),
  );
}

export async function handleSpry(request, env = {}, fetchImpl = fetch) {
  if (!allowedOrigin(request, env)) return json({ error: "forbidden_origin" }, 403);
  const body = await readJsonLimit(request, 200_000);
  if (!body) return json({ error: "bad_json" }, 400);
  const messages = normalizePreviewMessages(body.messages);
  if (!messages.length) return json({ error: "empty" }, 400);

  // Deterministic safety screen first: no model needed, no daily cap spent.
  const screen = screenRedFlags(userIntakeText(messages));
  if (screen.outcome === "emergency") {
    return text(redFlagPatientMessage(screen).replace(/\s*You will not be charged\.\s*$/, ""));
  }

  if (!env.ANTHROPIC_API_KEY) return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 503);
  if (!env.DB) return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 503);
  const ip = request.headers.get("cf-connecting-ip") || "unknown";
  if (!(await countTurn(env.DB, ip, env))) {
    return json({ error: "daily_limit", message: "Spry has reached today's chat limit. Please call or text (731) 415-0724, or try again tomorrow." }, 429);
  }

  const models = env.SPRY_MODEL ? [env.SPRY_MODEL, ...PREVIEW_MODELS.filter((m) => m !== env.SPRY_MODEL)] : PREVIEW_MODELS;
  for (const model of models) {
    let r;
    try {
      r = await fetchImpl(ANTHROPIC_URL, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-api-key": env.ANTHROPIC_API_KEY,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: PREVIEW_LIMITS.maxTokens,
          temperature: 0.4,
          stream: true,
          system: SPRY_GUEST_PROMPT,
          messages,
        }),
      });
    } catch (e) {
      console.error(`spry preview unavailable: ${model} ${e?.name || "Error"}`);
      continue;
    }
    if (!r.ok || !r.body) {
      // Status only. An error body can echo what the patient typed.
      console.error(`spry preview unavailable: ${model} status=${r.status}`);
      try { await r.body?.cancel(); } catch { /* ignore */ }
      continue;
    }
    return new Response(anthropicTextStream(r.body), {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-spry-mode": "guest" },
    });
  }
  return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 502);
}
