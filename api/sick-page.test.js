import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { access, mkdtemp, readFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { guestPrompt, SPRY_GUEST_PROMPT } from "../cloudflare/spry-prompt.js";
import { onRequestPost } from "../functions/api/spry.js";
import { handleSpryAws } from "../aws/guest/spry.js";

const root = path.join(import.meta.dirname, "..");

test("/sick: sick visits only, same chat box as the homepage, ready for ads", async () => {
  const out = path.join(await mkdtemp(path.join(os.tmpdir(), "ispry-sick-")), "dist");
  await promisify(execFile)(process.execPath, [path.join(root, "scripts", "build-free-site.mjs"), out]);
  const html = await readFile(path.join(out, "sick.html"), "utf8");
  // What ad reviewers must not find here.
  assert.doesNotMatch(html, /glp-?1|semaglutide|tirzepatide|weight[- ]loss|erectile|hair[- ]loss|refill|prescription|become a member/i);
  assert.doesNotMatch(html, /fbq|gtag|googletagmanager|connect\.facebook|analytics\.tiktok/i, "no ad pixels");
  assert.doesNotMatch(html, /SITE_CSS|<!--CHAT-->|fonts\.googleapis/);
  assert.match(html, /<meta name="robots" content="noindex">/);
  assert.match(html, /<body data-spry-page="sick">/);
  for (const id of ["composerIdle", "qIdle", "chatShell", "msgs", "composer", "q", "send", "reset", "srLive", "starters", "chips"]) {
    assert.equal(html.split(`id="${id}"`).length, 2, id);
  }
  assert.match(html, /call 911/i);
  assert.match(html, /can't swallow fluids/);
  assert.doesNotMatch(html, /<a [^>]*href="\/(?:#[^"]*)?"/, "no link to the homepage and its other services");
  for (const f of ["sick-hero.jpg", "sick-doctor.jpg"]) await access(path.join(out, "media", f));
  const js = (h) => /\/spry-preview\.js\?v=(\d+)/.exec(h)[1];
  assert.equal(js(html), js(await readFile(path.join(out, "index.html"), "utf8")), "same cached chat script on both pages");
  assert.doesNotMatch(await readFile(path.join(out, "sitemap.xml"), "utf8"), /\/sick</);
});

test("sick page adds its scope after the full safety rules; other pages are unchanged", () => {
  assert.equal(guestPrompt(undefined), SPRY_GUEST_PROMPT);
  assert.equal(guestPrompt("anything else"), SPRY_GUEST_PROMPT);
  const p = guestPrompt("sick");
  assert.ok(p.startsWith(SPRY_GUEST_PROMPT));
  assert.match(p, /SICK VISITS ONLY/);
  assert.match(p, /safety rules above still come first/);
});

test("both servers use the page's prompt, and still screen emergencies first", async () => {
  const post = (body) => new Request("https://ispry.ai/api/spry", {
    method: "POST", headers: { "content-type": "application/json", origin: "https://ispry.ai" }, body: JSON.stringify(body),
  });
  const db = { prepare() { return { bind() { return this; }, async run() { return {}; }, async first() { return { count: 1 }; } }; } };
  const messages = [{ role: "user", content: "Sore throat" }];
  const real = globalThis.fetch;
  let sent = [];
  globalThis.fetch = async (_u, init) => { sent.push(JSON.parse(init.body).system); return new Response("data: {\"type\":\"message_stop\"}\n\n"); };
  try {
    await onRequestPost({ request: post({ messages, page: "sick" }), env: { ANTHROPIC_API_KEY: "k", DB: db } });
    await onRequestPost({ request: post({ messages }), env: { ANTHROPIC_API_KEY: "k", DB: db } });
    assert.deepEqual(sent, [guestPrompt("sick"), SPRY_GUEST_PROMPT]);
    sent = [];
    const em = await onRequestPost({ request: post({ page: "sick", messages: [{ role: "user", content: "my throat is closing" }] }), env: { ANTHROPIC_API_KEY: "k", DB: db } });
    assert.match(await em.text(), /^\[EMERGENCY\].*911/);
    assert.equal(sent.length, 0);
  } finally {
    globalThis.fetch = real;
  }
  let aws;
  await handleSpryAws(post({ messages, page: "sick" }), {
    env: { SPRY_BEDROCK_MODELS: "m" }, store: { async bump() { return 1; } },
    invoke: async ({ body }) => { aws = JSON.parse(body).system; return (async function* () { yield { type: "message_stop" }; })(); },
  });
  assert.equal(aws, guestPrompt("sick"));
});
