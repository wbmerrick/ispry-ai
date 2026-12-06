import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { bumpSource, normalizeSource, normalizeStage, summarizeSources, SOURCES, STAGES } from "./_lib/attribution.js";
import { handleTrack } from "./track.js";
import { loadOpsSummary } from "./_lib/ops-metrics.js";

const root = path.join(import.meta.dirname, "..");

test("sources normalize to a fixed list; unknown values count as other", () => {
  assert.equal(normalizeSource("TikTok"), "tiktok");
  assert.equal(normalizeSource("ig"), "instagram");
  assert.equal(normalizeSource("google-business"), "gbp");
  assert.equal(normalizeSource("someone@example.com"), "other");
  assert.equal(normalizeSource("<script>"), "other");
  assert.equal(normalizeSource(""), "");
  assert.equal(normalizeStage("paid"), "paid");
  assert.equal(normalizeStage("diagnosis"), "");
  for (const s of SOURCES) assert.match(s, /^[a-z0-9-]{1,24}$/);
});

test("the migration allows exactly the stages the code sends", async () => {
  const sql = await readFile(path.join(root, "supabase", "migrations", "20261206010000_ispry_source_daily.sql"), "utf8");
  for (const stage of STAGES) assert.match(sql, new RegExp(`'${stage}'::text`));
  assert.match(sql, /enable row level security/);
  assert.match(sql, /revoke all on table public\.ispry_source_daily from public, anon, authenticated/);
  const code = sql.replace(/--.*$/gm, "");
  assert.doesNotMatch(code, /email|user_id|ip_address|\bpath\b/i);
});

test("bumpSource calls the RPC with only the source and stage", async () => {
  const calls = [];
  const fetchImpl = async (url, init) => { calls.push({ url, body: JSON.parse(init.body) }); return { ok: true, status: 200 }; };
  const env = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" };
  assert.deepEqual(await bumpSource("FB", "visit", { env, fetchImpl }), { saved: true });
  assert.equal(calls[0].url, "https://x.supabase.co/rest/v1/rpc/ispry_bump_source");
  assert.deepEqual(calls[0].body, { p_source: "facebook", p_stage: "visit" });
  assert.equal((await bumpSource("fb", "nope", { env, fetchImpl })).saved, false);
  assert.equal((await bumpSource("fb", "visit", { env: {}, fetchImpl })).reason, "not_configured");
  assert.equal(calls.length, 1);
});

function call(req, deps) {
  return new Promise((resolve) => {
    const res = { statusCode: 200, setHeader() {}, end() { resolve(this.statusCode); } };
    handleTrack(req, res, deps);
  });
}

test("/api/track needs a site Origin and a valid stage, and returns no body", async () => {
  const bumped = [];
  const deps = { rateLimit: async () => ({ ok: true }), bump: async (s, st) => { bumped.push([s, st]); return { saved: true }; } };
  const good = { method: "POST", headers: { origin: "https://ispry.ai" }, body: { source: "tiktok", stage: "visit" } };
  assert.equal(await call(good, deps), 204);
  assert.equal(await call({ ...good, headers: {} }, deps), 403);
  assert.equal(await call({ ...good, headers: { origin: "https://evil.example" } }, deps), 403);
  assert.equal(await call({ ...good, method: "GET" }, deps), 405);
  assert.equal(await call({ ...good, body: { source: "tiktok", stage: "bogus" } }, deps), 400);
  assert.equal(await call({ ...good, body: "not json" }, deps), 400);
  assert.equal(await call(good, { ...deps, rateLimit: async () => ({ ok: false }) }), 429);
  assert.deepEqual(bumped, [["tiktok", "visit"]]);
});

test("summarizeSources groups by source and drops bad rows", () => {
  const out = summarizeSources([
    { day: "2026-12-05", source: "tiktok", stage: "visit", count: 10 },
    { day: "2026-12-06", source: "tiktok", stage: "visit", count: 5 },
    { day: "2026-12-06", source: "tiktok", stage: "paid", count: 1 },
    { day: "2026-12-06", source: "facebook", stage: "visit", count: 3 },
    { day: "2026-12-06", source: "facebook", stage: "weird", count: 3 },
    { day: "2026-11-01", source: "facebook", stage: "visit", count: 99 },
    { day: "2026-12-06", source: "gbp", stage: "visit", count: -1 },
  ], "2026-11-20");
  assert.deepEqual(out.map((r) => [r.source, r.visit, r.paid]), [["tiktok", 15, 1], ["facebook", 3, 0]]);
});

test("ops summary shows sources, or null when the table is missing", async () => {
  const env = { SUPABASE_URL: "https://x.supabase.co", SUPABASE_SERVICE_ROLE_KEY: "k" };
  const now = Date.parse("2026-12-06T18:00:00Z");
  const fetchFor = (sourceRows) => async (url) => {
    if (url.includes("ispry_source_daily")) {
      return sourceRows ? { ok: true, status: 200, json: async () => sourceRows } : { ok: false, status: 404, json: async () => ({}) };
    }
    return { ok: true, status: 200, json: async () => [] };
  };
  const on = await loadOpsSummary({ now, days: 30, env, fetchImpl: fetchFor([{ day: "2026-12-05", source: "tiktok", stage: "visit", count: 4 }]) });
  assert.equal(on.ok, true);
  assert.equal(on.summary.sources[0].source, "tiktok");
  assert.equal(on.summary.sources[0].visit, 4);
  const off = await loadOpsSummary({ now, days: 30, env, fetchImpl: fetchFor(null) });
  assert.equal(off.ok, true);
  assert.equal(off.summary.sources, null);
});

test("every page loads the tracking script, and the site sends funnel events to it", async () => {
  const { readdir } = await import("node:fs/promises");
  const publicDir = path.join(root, "public");
  for (const name of (await readdir(publicDir)).filter((n) => n.endsWith(".html"))) {
    const html = await readFile(path.join(publicDir, name), "utf8");
    assert.match(html, /<script defer src="\/src\.js\?v=\d+"><\/script>/, name);
  }
  const src = await readFile(path.join(publicDir, "src.js"), "utf8");
  for (const event of ["chat_start", "account_created", "handoff_ok", "checkout_click", "paid_return"]) assert.match(src, new RegExp(event));
  assert.doesNotMatch(src, /email|first_name|phone|symptom/i);
  assert.match(await readFile(path.join(publicDir, "home.js"), "utf8"), /window\.ispryq = window\.ispryq \|\| \[\]\)\.push\(name\)/);
  assert.match(await readFile(path.join(publicDir, "account.js"), "utf8"), /global\.ispryq = global\.ispryq \|\| \[\]\)\.push\(name\)/);
});

test("each city page is in the sitemap, has a clean URL, and is linked from care", async () => {
  const { readdir } = await import("node:fs/promises");
  const publicDir = path.join(root, "public");
  const cities = (await readdir(publicDir)).filter((n) => /^telehealth-[a-z-]+-tn\.html$/.test(n));
  assert.ok(cities.length >= 11, "expected Jackson plus the new city pages");
  const sitemap = await readFile(path.join(publicDir, "sitemap.xml"), "utf8");
  const care = await readFile(path.join(publicDir, "care.html"), "utf8");
  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  for (const name of cities) {
    const slug = name.replace(/\.html$/, "");
    assert.ok(sitemap.includes(`https://ispry.ai/${name}`), `${name} sitemap`);
    assert.ok(care.includes(`href="/${name}"`), `${name} care link`);
    assert.ok(vercel.redirects.some((r) => r.source === `/${slug}` && r.destination === `/${name}`), `${name} redirect`);
    const html = await readFile(path.join(publicDir, name), "utf8");
    assert.match(html, new RegExp(`<link rel="canonical" href="https://ispry.ai/${name}">`));
    assert.match(html, /call 911/);
    assert.match(html, /class="city-links"/);
  }
});

test("condition pages: listed, safe, and their topic pre-fills the chat", async () => {
  const publicDir = path.join(root, "public");
  const home = await readFile(path.join(publicDir, "home.js"), "utf8");
  const care = await readFile(path.join(publicDir, "care.html"), "utf8");
  const sitemap = await readFile(path.join(publicDir, "sitemap.xml"), "utf8");
  for (const [name, topic] of [
    ["pink-eye-treatment-tennessee.html", "pink-eye"],
    ["yeast-infection-treatment-tennessee.html", "yeast"],
    ["allergy-treatment-tennessee.html", "allergies"],
    ["cold-sore-treatment-tennessee.html", "cold-sores"],
  ]) {
    const html = await readFile(path.join(publicDir, name), "utf8");
    assert.ok(home.includes(`${/-/.test(topic) ? `"${topic}"` : topic}: "`), `${topic} topic`);
    assert.match(html, new RegExp(`/\\?topic=${topic}#ask`));
    assert.doesNotMatch(html, /topic=sinus/);
    assert.match(html, /call 911/i);
    assert.match(html, /A physician decides any prescription\. Spry does not\./);
    assert.ok(care.includes(`href="/${name}"`) && sitemap.includes(`/${name}`), name);
  }
});
