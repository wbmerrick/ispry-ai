import test from "node:test";
import assert from "node:assert/strict";
import { onRequestPost, onRequestGet } from "../functions/api/spry.js";
import { normalizePreviewMessages, PREVIEW_MODELS } from "../cloudflare/spry.js";
import { SPRY_GUEST_PROMPT } from "../cloudflare/spry-prompt.js";
import { SPRY_SYSTEM_PROMPT } from "../api/_lib/spry-prompt.js";

function usageDb(start = 0) {
  const counts = new Map();
  return {
    counts,
    prepare(sql) {
      let args = [];
      return {
        bind(...a) { args = a; return this; },
        async run() { return { success: true }; },
        async first() {
          const key = `${args[0]}|${args[1]}`;
          const n = (counts.get(key) ?? start) + 1;
          counts.set(key, n);
          return { count: n };
        },
      };
    },
  };
}

const post = (body, origin = "https://ispry.ai", ip = "1.2.3.4") =>
  new Request("https://ispry.ai/api/spry", {
    method: "POST",
    headers: { "content-type": "application/json", "cf-connecting-ip": ip, ...(origin ? { origin } : {}) },
    body: JSON.stringify(body),
  });

function sse(...texts) {
  const lines = texts.map((t) => typeof t === "object"
    ? `data: ${JSON.stringify(t)}\n\n`
    : `event: content_block_delta\ndata: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: t } })}\n\n`);
  if (!texts.some((t) => typeof t === "object")) lines.push(`data: ${JSON.stringify({ type: "message_stop" })}\n\n`);
  return new Response(new ReadableStream({
    start(c) { for (const l of lines) c.enqueue(new TextEncoder().encode(l)); c.close(); },
  }), { status: 200, headers: { "content-type": "text/event-stream" } });
}

const env = (extra = {}) => ({ ANTHROPIC_API_KEY: "test-key", DB: usageDb(), ...extra });

test("Spry preview streams Anthropic text with the preview prompt", async () => {
  const realFetch = globalThis.fetch;
  let sent;
  globalThis.fetch = async (url, init) => { sent = { url, init }; return sse("Quick check: ", "are you 18?"); };
  try {
    const r = await onRequestPost({ request: post({ messages: [{ role: "assistant", content: "hi" }, { role: "user", content: "Sore throat" }] }), env: env() });
    assert.equal(r.status, 200);
    assert.equal(await r.text(), "Quick check: are you 18?");
    assert.equal(sent.url, "https://api.anthropic.com/v1/messages");
    assert.equal(sent.init.headers["x-api-key"], "test-key");
    const body = JSON.parse(sent.init.body);
    assert.equal(body.model, PREVIEW_MODELS[0]);
    assert.equal(body.system, SPRY_GUEST_PROMPT);
    assert.deepEqual(body.messages, [{ role: "user", content: "Sore throat" }], "leading assistant turn dropped");
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Spry preview falls back to the next model, then a friendly 502", async () => {
  const realFetch = globalThis.fetch;
  const models = [];
  globalThis.fetch = async (_u, init) => { models.push(JSON.parse(init.body).model); return new Response("err", { status: 529 }); };
  try {
    const r = await onRequestPost({ request: post({ messages: [{ role: "user", content: "Rash" }] }), env: env() });
    assert.equal(r.status, 502);
    assert.match((await r.json()).message, /try again|731/);
    assert.deepEqual(models, PREVIEW_MODELS);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Spry preview: emergencies answered without the model; origin, key and caps enforced", async () => {
  const realFetch = globalThis.fetch;
  let called = 0;
  globalThis.fetch = async () => { called++; return sse("ok"); };
  try {
    const em = await onRequestPost({ request: post({ messages: [{ role: "user", content: "crushing chest pain and I can't breathe" }] }), env: env() });
    assert.match(await em.text(), /^\[EMERGENCY\].*911/);
    assert.equal(called, 0);
    assert.equal((await onRequestPost({ request: post({ messages: [{ role: "user", content: "x" }] }, "https://evil.example"), env: env() })).status, 403);
    assert.equal((await onRequestPost({ request: post({ messages: [{ role: "user", content: "x" }] }), env: env({ ANTHROPIC_API_KEY: "" }) })).status, 503);
    assert.equal((await onRequestPost({ request: post({ messages: [] }), env: env() })).status, 400);
    const capped = await onRequestPost({ request: post({ messages: [{ role: "user", content: "cough" }] }), env: env({ DB: usageDb(120) }) });
    assert.equal(capped.status, 429);
    assert.equal(called, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("Spry preview stores counts only, never chat text", async () => {
  const realFetch = globalThis.fetch;
  globalThis.fetch = async () => sse("ok");
  try {
    const db = usageDb();
    await onRequestPost({ request: post({ messages: [{ role: "user", content: "secret symptom words" }] }), env: env({ DB: db }) });
    const keys = [...db.counts.keys()].join(" ");
    assert.doesNotMatch(keys, /secret|1\.2\.3\.4/);
    assert.match(keys, /\|all/);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("normalizePreviewMessages merges repeats and trims", () => {
  const m = normalizePreviewMessages([
    { role: "user", content: "a" }, { role: "user", content: "b" }, { role: "system", content: "x" },
    { role: "assistant", content: "c" }, { role: "user", content: "z".repeat(5000) },
  ]);
  assert.deepEqual(m.map((x) => x.role), ["user", "assistant", "user"]);
  assert.equal(m[0].content, "a\n\nb");
  assert.equal(m[2].content.length, 1500);
});

test("Spry preview check reports setup without calling the model", async () => {
  const r = await onRequestGet({ request: new Request("https://ispry.ai/api/spry?check=1"), env: env() });
  assert.deepEqual(await r.json(), { ok: true, mode: "guest", ai_key_set: true, database: true });
});

test("guest prompt is the full intake, adapted for no account and portal booking", () => {
  const p = SPRY_GUEST_PROMPT;
  for (const must of ["[EMERGENCY]", "988", "911", "[SYNOPSIS]", "[READY]", "[MEMBER]", "CHART FACTS", "Red flags negative", "Kidney disease",
    "Tennessee", "18 or older", "assigned at birth", "Copy my summary", "patient portal", "$125", "$75"]) {
    assert.ok(p.includes(must), must);
  }
  assert.ok(p.startsWith(SPRY_SYSTEM_PROMPT.slice(0, 200)), "same opening as the main prompt");
  assert.doesNotMatch(p, /ACCOUNT FIRST|server stops the chat|already arrive from the iSpry account|filed to their chart/);
  assert.match(p, /Never mention a waitlist or an opening date/);
  assert.doesNotMatch(p, /January 2027/);
});

test("Spry preview marks a reply cut off by an in-stream error or a missing message_stop", async () => {
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = async () => sse("Partial ans", { type: "error", error: { type: "overloaded_error", message: "echo of patient text" } }, "more");
    let r = await onRequestPost({ request: post({ messages: [{ role: "user", content: "cough" }] }), env: env() });
    let t = await r.text();
    assert.equal(t, "Partial ans\n[SPRY_INCOMPLETE]");
    globalThis.fetch = async () => sse("Partial ans", { type: "ping" });
    r = await onRequestPost({ request: post({ messages: [{ role: "user", content: "cough" }] }), env: env() });
    assert.match(await r.text(), /\[SPRY_INCOMPLETE\]$/);
  } finally {
    globalThis.fetch = realFetch;
  }
});
