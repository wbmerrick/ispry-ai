import test from "node:test";
import assert from "node:assert/strict";
import { readFile, access } from "node:fs/promises";
import path from "node:path";

const root = path.join(import.meta.dirname, "..");
const home = path.join(root, "public", "index.html");

test("the homepage stage keeps prices, the video, and the dusk room", async () => {
  const html = await readFile(home, "utf8");
  assert.match(html, /stage\.css\?v=20261208/);
  assert.match(html, /stage\.js\?v=20261209/);
  assert.match(html, /id="deskNow">Reviewed 24\/7</);
  assert.match(html, /id="care-h">Pick a visit\./);
  assert.match(html, /\$75/);
  assert.match(html, /\$125/);
  assert.match(html, /how-ispry-works\.mp4\?v=20261205/);
  assert.doesNotMatch(html, /HIPAA-compliant|wilbur|merrick|1497231054|will\.jpg/i);
  const links = [...html.matchAll(/href="(\/[^"]+-tennessee\.html)"/g)].map((m) => m[1]);
  assert.ok(links.length >= 11);
  for (const href of links) {
    await access(path.join(root, "public", href.slice(1)));
  }
  const css = await readFile(path.join(root, "public", "stage.css"), "utf8");
  assert.match(css, /prefers-reduced-motion/);
  const js = await readFile(path.join(root, "public", "stage.js"), "utf8");
  assert.match(js, /America\/Chicago/);
  assert.doesNotMatch(js, /fetch\(|localStorage|AKUTE|sk_live|sk_test/);
});
