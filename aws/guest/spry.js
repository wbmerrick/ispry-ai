// Spry chat on AWS: same rules as cloudflare/spry.js, but the model is Claude on
// Amazon Bedrock (covered by the AWS BAA) and the daily counts live in DynamoDB.
// Stateless: the conversation is never stored or logged. Logs carry status and
// error type only, never anything the patient typed.

import { centralDay, json, readJsonLimit } from "../../cloudflare/lib.js";
import {
  normalizePreviewMessages,
  PREVIEW_LIMITS,
  SPRY_INCOMPLETE,
  SPRY_PREVIEW_UNAVAILABLE,
} from "../../cloudflare/spry.js";
import { SPRY_GUEST_PROMPT } from "../../cloudflare/spry-prompt.js";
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

  const payload = JSON.stringify({
    anthropic_version: "bedrock-2023-05-31",
    max_tokens: PREVIEW_LIMITS.maxTokens,
    temperature: 0.4,
    system: SPRY_GUEST_PROMPT,
    messages,
  });
  for (const modelId of models) {
    let events;
    try {
      events = (await invoke({ modelId, body: payload }))[Symbol.asyncIterator]();
    } catch (e) {
      // Error name and status only. Bedrock error messages can echo the request.
      console.error(`spry bedrock unavailable: ${modelId} ${e?.name || "Error"} status=${e?.$metadata?.httpStatusCode || "-"}`);
      continue;
    }
    return new Response(eventsToTextStream(events), {
      status: 200,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store", "x-spry-mode": "guest" },
    });
  }
  return json({ error: "spry_unavailable", message: SPRY_PREVIEW_UNAVAILABLE }, 502);
}
