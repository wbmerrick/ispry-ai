// Spry chat on AWS: same rules as cloudflare/spry.js, but the model is Claude on
// Amazon Bedrock (covered by the AWS BAA) and the daily counts live in DynamoDB.
// Stateless: the conversation is never stored or logged. Logs carry status and
// error type only, never anything the patient typed.

import { centralDay, json, readJsonLimit } from "../../cloudflare/lib.js";
import {
  normalizePreviewMessages,
  SPRY_INCOMPLETE,
  SPRY_PREVIEW_UNAVAILABLE,
} from "../../cloudflare/spry.js";
import { guestPrompt } from "../../cloudflare/spry-prompt.js";
import { redFlagPatientMessage, screenRedFlags, userIntakeText } from "../../api/_lib/red-flags.js";

const enc = new TextEncoder();
const dec = new TextDecoder();

function text(body, status = 200) {
  return new Response(body, { status, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
}

async function sha256Hex(s) {
  const buf = await crypto.subtle.digest("SHA-256", enc.encode(s));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}

/** Bedrock model IDs to try, in order (set by the deploy from the account's inference profiles). */
export function bedrockModels(env = {}) {
  return String(env.SPRY_BEDROCK_MODELS || "").split(",").map((s) => s.trim()).filter(Boolean);
}

// Claude 5.x thinks before it answers, and that counts against max_tokens, so leave
// room for it on top of the reply. Longer than cloudflare/spry.js on purpose.
export const BEDROCK_MAX_TOKENS = 6000;

/**
 * Request body for one model. No temperature/top_p/top_k for 5.x: Claude 5.x answers any
 * of them with a 400, so it gets low effort instead (a short pause before Spry's first
 * word). Claude 4.x keeps the temperature the live chat uses.
 */
export function bedrockBody(modelId, { system, messages }) {
  const body = { anthropic_version: "bedrock-2023-05-31", max_tokens: BEDROCK_MAX_TOKENS, system, messages };
  if (/claude-(?:sonnet|haiku|opus)-(?:[5-9]|\d{2})(?!\d)/.test(modelId)) body.output_config = { effort: "low" };
  else body.temperature = 0.4;
  return JSON.stringify(body);
}

/**
 * A fixed label for a Bedrock error, safe to log. The error's own message is never
 * logged, because it can echo what the patient typed.
 */
export function bedrockErrorHint(e) {
  const m = String(e?.message || "");
  if (/not available for this account/i.test(m)) return "model-not-offered-to-this-account";
  if (/operation not allowed/i.test(m)) return "account-not-enabled-for-bedrock";
  if (/model identifier is invalid/i.test(m)) return "invalid-model-id";
  if (/malformed input/i.test(m)) return "malformed-request";
  if (/use case/i.test(m)) return "use-case-form-missing";
  if (/aws-marketplace|marketplace/i.test(m)) return "marketplace-subscription-missing";
  if (/INVALID_PAYMENT_INSTRUMENT|payment instrument/i.test(m)) return "payment-method";
  if (/explicit deny|not authorized to perform/i.test(m)) return "iam-permission";
  if (/temperature|top_p|top_k|output_config|effort|thinking|max_tokens/i.test(m)) return "request-setting-rejected";
  if (/on-demand throughput/i.test(m)) return "needs-inference-profile";
  if (/too many (?:tokens|requests)|quota/i.test(m)) return "quota";
  return "other";
}

/** One turn for this IP and one for the whole site. False when either daily cap is reached. */
export async function countTurn(store, ip, env = {}) {
  const day = centralDay();
  const perIp = Number(env.SPRY_DAILY_PER_IP) || 120;
  const total = Number(env.SPRY_DAILY_TOTAL) || 3000;
  const ipKey = (await sha256Hex(`${day}|${ip}|${env.SPRY_IP_SALT || "ispry"}`)).slice(0, 24);
  if ((await store.bump(`spry#${day}#ip#${ipKey}`)) > perIp) return false;
  return (await store.bump(`spry#${day}#all`)) <= total;
}

/** Default Bedrock caller: returns an async iterator of Anthropic stream events. */
async function defaultInvoke({ modelId, body }) {
  const { BedrockRuntimeClient, InvokeModelWithResponseStreamCommand } = await import("@aws-sdk/client-bedrock-runtime");
  defaultInvoke.client ||= new BedrockRuntimeClient({});
  const out = await defaultInvoke.client.send(
    new InvokeModelWithResponseStreamCommand({ modelId, contentType: "application/json", accept: "application/json", body }),
  );
  return (async function* () {
    for await (const ev of out.body) {
      if (ev.chunk?.bytes) {
        yield JSON.parse(dec.decode(ev.chunk.bytes));
      } else {
        // modelStreamErrorException, throttlingException, etc. Name only.
        const kind = Object.keys(ev)[0] || "unknown";
        yield { type: "error", error: { type: kind } };
      }
    }
  })();
}

/** Anthropic-format events → plain text for the browser, with the same incomplete marker. */
export function eventsToTextStream(events) {
  let stopped = false;
  let failed = false;
  return new ReadableStream({
    // Each pull reads events until it has text to hand over (or the stream ends),
    // because a pull that enqueues nothing is not called again.
    async pull(controller) {
      try {
        for (;;) {
          const { value: ev, done } = await events.next();
          if (done) {
            if (!stopped && !failed) controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
            controller.close();
            return;
          }
          if (ev.type === "content_block_delta" && ev.delta?.type === "text_delta" && ev.delta.text) {
            if (!failed) { controller.enqueue(enc.encode(ev.delta.text)); return; }
          } else if (ev.type === "message_delta" && ["max_tokens", "refusal"].includes(ev.delta?.stop_reason) && !failed) {
            // The reply was cut off or declined: tell the page, instead of ending as if complete.
            failed = true;
            console.error(`spry bedrock stopped early: ${ev.delta.stop_reason}`);
            controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
            return;
          } else if (ev.type === "message_stop") {
            stopped = true;
          } else if (ev.type === "error" && !failed) {
            failed = true;
            console.error(`spry bedrock stream error: ${String(ev.error?.type || "unknown").slice(0, 40)}`);
            controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
            return;
          }
        }
      } catch (e) {
        if (!failed) {
          failed = true;
          console.error(`spry bedrock stream error: ${String(e?.name || "Error").slice(0, 40)}`);
          controller.enqueue(enc.encode(`\n${SPRY_INCOMPLETE}`));
        }
        controller.close();
      }
    },
    async cancel() {
      try { await events.return?.(); } catch { /* ignore */ }
    },
  });
}

export async function handleSpryAws(request, { env = {}, store, ip = "unknown", invoke = defaultInvoke } = {}) {
  const body = await readJsonLimit(request, 200_000);
  if (!body) return json({ error: "bad_json" }, 400);
  const messages = normalizePreviewMessages(body.messages);
  if (!messages.length) return json({ error: "empty" }, 400);

  // Deterministic safety screen first: no model call, no daily cap spent.
  const screen = screenRedFlags(userIntakeText(messages));
  if (screen.outcome === "emergency") {
    return text(redFlagPatientMessage(screen).replace(/\s*You will not be charged\.\s*$/, ""));
  }

  const models = bedrockModels(env);
  if (!models.length || !store) return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 503);
  if (!(await countTurn(store, ip, env))) {
    return json({ error: "daily_limit", message: "Spry has reached today's chat limit. Please call or text (731) 415-0724, or try again tomorrow." }, 429);
  }

  const system = guestPrompt(body.page);
  for (const modelId of models) {
    let events;
    try {
      events = (await invoke({ modelId, body: bedrockBody(modelId, { system, messages }) }))[Symbol.asyncIterator]();
    } catch (e) {
      // Error name, status and a fixed label only. Bedrock error messages can echo the request.
      console.error(`spry bedrock unavailable: ${modelId} ${e?.name || "Error"} status=${e?.$metadata?.httpStatusCode || "-"} hint=${bedrockErrorHint(e)}`);
      continue;
    }
    return new Response(eventsToTextStream(events), {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-spry-mode": "guest" },
    });
  }
  return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 502);
}
