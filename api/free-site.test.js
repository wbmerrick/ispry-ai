import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, readdir, access } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { onRequestPost as waitlist } from "../functions/api/waitlist.js";
import { onRequestPost as track } from "../functions/api/track.js";
import { onRequest as employer } from "../functions/api/employer-interest.js";
import { onRequest as health } from "../functions/api/health.js";
import { onRequestGet as checkout } from "../functions/api/checkout.js";

const root = path.join(import.meta.dirname, "..");
const run = promisify(execFile);

function fakeDb() {
  const calls = [];
  return {
    calls,
    prepare(sql) {
      const stmt = { sql, args: [] };
      return {
        bind(...a) { stmt.args = a; return this; },
        async run() { calls.push(stmt); return { success: true }; },
        async first() { calls.push(stmt); return { n: 0 }; },
      };
    },
  };
}

const post = (body, origin = "https://ispry.ai") =>
  new Request("https://ispry.ai/api/x", {
    method: "POST",
    headers: { "content-type": "application/json", ...(origin ? { origin } : {}) },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

test("free site build: full Spry chat, no sign-in code, no opening date, headers and redirects", async () => {
  const out = path.join(await mkdtemp(path.join(os.tmpdir(), "ispry-free-")), "dist");
  await run(process.execPath, [path.join(root, "scripts", "build-free-site.mjs"), out]);
  const index = await readFile(path.join(out, "index.html"), "utf8");
  assert.doesNotMatch(index, /id="waitlistForm"|January 2027|Join the waitlist/);
  assert.doesNotMatch(index, /supabase|account\.js|home\.js|acctOpenBtn|_vercel\/insights|member\.html/);
  assert.match(index, /id="talkIdle"/);
  assert.match(index, /id="speaker"/);
  assert.match(index, /<a class="btn btn-ghost" href="https:\/\/ispry\.akutehealth\.com"[^>]*>Sign in<\/a>/);
  assert.match(index, /href="https:\/\/ispry\.akutehealth\.com"[^>]*>My care<\/a>/);
  assert.match(index, /id="qIdle"/);
  assert.match(index, /id="chatShell"/);
  assert.match(index, /Chat with Spry first/);
  assert.match(index, />Start a \$75 visit</);
  assert.match(index, /<script src="\/intake-ui\.js[^"]*"><\/script>\n<script src="\/spry-preview\.js[^"]*"><\/script>/);
  await access(path.join(out, "spry-preview.js"));
  await access(path.join(out, "intake-ui.js"));
  for (const gone of ["member.html", "ops.html", "account.js", "vendor/supabase.min.js"]) {
    await assert.rejects(access(path.join(out, gone)), gone);
  }
  const headers = await readFile(path.join(out, "_headers"), "utf8");
  const csp = /Content-Security-Policy: (.*)/.exec(headers)[1];
  for (const line of headers.split("\n")) assert.ok(line.length <= 2000, "Cloudflare drops header lines over 2,000 characters");
  assert.match(csp, /script-src 'self'/);
  assert.doesNotMatch(csp, /script-src[^;]*unsafe-inline/);
  assert.match(csp, /frame-ancestors 'none'/);
  for (const name of (await readdir(out)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(path.join(out, name), "utf8");
    assert.doesNotMatch(html, /member\.html|_vercel\/insights/, name);
    const re = /<script\b([^>]*)>([\s\S]*?)<\/script>/gi;
    let m;
    while ((m = re.exec(html))) {
      if (/\bsrc\s*=/.test(m[1])) continue;
      assert.match(m[1], /type="application\/ld\+json"/, `${name}: only JSON-LD may be inline`);
    }
  }
  const redirects = await readFile(path.join(out, "_redirects"), "utf8");
  assert.doesNotMatch(redirects, /\.html/);
  assert.match(redirects, /^\/glp-1 \/weight-loss-tennessee 301$/m);
  assert.match(redirects, /^\/api\/health\/ \/api\/health 308$/m);
  assert.doesNotMatch(await readFile(path.join(out, "sitemap.xml"), "utf8"), /\.html<\/loc>/);
});

test("pages /api/health is JSON even when no secrets are set", async () => {
  const res = await health({ request: new Request("https://ispry.ai/api/health"), env: {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.status, "ok");
  assert.ok(Array.isArray(body.unconfigured));
  assert.ok(body.unconfigured.includes("AI_GATEWAY_API_KEY"));
  assert.ok(body.unconfigured.includes("AKUTE_API_KEY"));
  const raw = JSON.stringify(body);
  assert.equal(raw.includes("sk_"), false);
  assert.equal(raw.includes("@"), false);
  const denied = await health({
    request: new Request("https://ispry.ai/api/health", { method: "POST" }),
    env: { STRIPE_SECRET_KEY: "sk_test_should_not_leak" },
  });
  assert.equal(denied.status, 405);
  assert.equal(JSON.stringify(await denied.json()).includes("sk_test"), false);
});

test("pages /api/checkout returns the public Stripe links and the visit price", async () => {
  const res = await checkout({ request: new Request("https://ispry.ai/api/checkout"), env: {} });
  assert.equal(res.status, 200);
  const body = await res.json();
  assert.equal(body.processor, "stripe");
  assert.equal(body.visit_price_usd, 75);
  assert.match(body.signup_url, /^https:\/\/buy\.stripe\.com\//);
  assert.match(body.portal_url, /^https:\/\/billing\.stripe\.com\//);
});

test("waitlist stores email, city and source only, from the site's own pages", async () => {
  const db = fakeDb();
  const r = await waitlist({ request: post({ email: "A@Example.com", city: "Jackson", source: "fb", symptoms: "should be ignored" }), env: { DB: db } });
  assert.equal(r.status, 200);
  const insert = db.calls.find((c) => c.sql.startsWith("insert into waitlist"));
  assert.deepEqual(insert.args, ["a@example.com", "Jackson", "facebook"]);
  assert.equal((await waitlist({ request: post({ email: "a@b.co" }, "https://evil.example"), env: { DB: db } })).status, 403);
  assert.equal((await waitlist({ request: post({ email: "a@b.co" }, ""), env: { DB: db } })).status, 403);
  assert.equal((await waitlist({ request: post({ email: "nope" }), env: { DB: db } })).status, 400);
  assert.equal((await waitlist({ request: post("not json"), env: { DB: db } })).status, 400);
  const before = db.calls.length;
  assert.equal((await waitlist({ request: post({ email: "bot@x.co", website: "spam.example" }), env: { DB: db } })).status, 200);
  assert.equal(db.calls.length, before, "honeypot is not stored");
  assert.equal((await waitlist({ request: post({ email: "a@b.co" }), env: {} })).status, 503);
});

test("track counts by source and stage; interest forms validate", async () => {
  const db = fakeDb();
  assert.equal((await track({ request: post({ source: "tiktok", stage: "visit" }), env: { DB: db } })).status, 204);
  assert.deepEqual(db.calls[0].args.slice(1), ["tiktok", "visit"]);
  assert.equal((await track({ request: post({ source: "tiktok", stage: "diagnosis" }), env: { DB: db } })).status, 400);
  const ok = await employer({ request: post({ name: "Ann", organization: "Acme", email: "ann@acme.com", note: "<b>hi</b>" }), env: { DB: db } });
  assert.equal(ok.status, 200);
  const row = db.calls.find((c) => c.sql.startsWith("insert into interest"));
  assert.equal(row.args[0], "employer");
  assert.equal(JSON.parse(row.args[3]).note, "bhi/b");
  const bad = await employer({ request: post({ name: "Ann", email: "ann@acme.com" }), env: { DB: db } });
  assert.equal(bad.status, 400);
});
