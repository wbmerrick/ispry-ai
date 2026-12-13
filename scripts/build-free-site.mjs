#!/usr/bin/env node
// Build the free site for Cloudflare Pages.
//   node scripts/build-free-site.mjs [outDir]   (default: dist-free)
// Copies public/, keeps the full Spry chat with no account (it ends with
// Copy my summary, Book a $75 visit in the Akute patient portal, and Become a
// member), removes sign-in and member pages, and writes Cloudflare _headers/_redirects
// from vercel.json. The Vercel site (public/) is not changed.

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.resolve(root, process.argv[2] || "dist-free");
const pub = path.join(root, "public");

// Pages and scripts that need sign-in or patient data. Not shipped.
const DROP = ["member.html", "member.js", "ops.html", "ops.js", "account.js", "home.js", "vendor/supabase.min.js"];

function must(html, from, to, label) {
  if (!html.includes(from)) throw new Error(`build-free-site: missing ${label}`);
  return html.replace(from, to);
}

function cutBetween(html, startMarker, endMarker, replacement, label) {
  const a = html.indexOf(startMarker);
  const b = a < 0 ? -1 : html.indexOf(endMarker, a);
  if (a < 0 || b < 0) throw new Error(`build-free-site: missing ${label}`);
  return html.slice(0, a) + replacement + html.slice(b + endMarker.length);
}

const GUEST_HINT =
  '<p class="intake-hint" id="intakeHint" aria-live="polite">No account needed to start. Please don\'t type your name or birthdate. Your physician reviews Spry\'s summary and can send treatment to your pharmacy.</p>';

function transformIndex(html) {
  // Spry stays, as an anonymous preview. Voice needs the paid speech route, so it goes.
  html = html.replace(/<p class="intake-hint" id="intakeHint"[^>]*>[\s\S]*?<\/p>/, GUEST_HINT);
  if (!html.includes(GUEST_HINT)) throw new Error("build-free-site: missing intake hint");
  html = html.replace(/\s*<button class="talk-btn"[\s\S]*?<\/button>/g, "");
  html = html.replace(/\s*<button class="icon-btn" type="button" id="speaker"[\s\S]*?<\/button>/, "");
  html = html.replace('placeholder="Tap Talk to speak, or type a reply"', 'placeholder="Type a reply, or tap an answer"');
  html = html.replace(/\s*<div class="voice-line" id="voiceLine"[\s\S]*?<\/div>\n/, "\n");
  html = must(html,
    '<p class="lede">Create a free account, chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy.</p>',
    '<p class="lede">Chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy.</p>',
    "hero lede");
  html = html.replace(/\s*<span class="acct-chip" id="acctChip"[\s\S]*?<\/span>\n/, "\n");
  html = html.replace(/\s*<button class="btn btn-ghost" type="button" id="acctOpenBtn">Sign in<\/button>/, "");
  html = html.replace(/<script src="\/vendor\/supabase\.min\.js[^"]*"><\/script>\n?/, "");
  html = html.replace(/<script src="\/account\.js[^"]*"><\/script>\n?/, "");
  if (!/<script src="\/intake-ui\.js[^"]*"><\/script>/.test(html)) throw new Error("build-free-site: missing intake-ui.js tag");
  html = must(html, '<script src="/home.js?v=20261206b"></script>',
    '<script src="/spry-preview.js?v=20261212b"></script>\n<script src="/waitlist.js?v=20261212b"></script>', "home.js tag");
  if (/supabase|account\.js|home\.js|acctOpenBtn|id="talk|id="speaker"/.test(html)) throw new Error("build-free-site: sign-in or voice code left in index.html");
  return html;
}

function transformPage(name, html) {
  html = html.replace(/<script defer src="\/_vercel\/insights\/script\.js"><\/script>\n?/g, "");
  html = html.replace(/\s*<a href="\/member\.html"[^>]*>[^<]*<\/a>/g, "");
  html = html.replace(/\s*<li>[^<]*<a href="\/member\.html">[^<]*<\/a><\/li>/g, "");
  // Cloudflare serves /page for page.html; point canonical and share links there.
  html = html.replace(/(<link rel="canonical" href="https:\/\/ispry\.ai\/[a-z0-9-]+)\.html"/g, '$1"');
  html = html.replace(/(<meta property="og:url" content="https:\/\/ispry\.ai\/[a-z0-9-]+)\.html"/g, '$1"');
  if (name === "index.html") html = transformIndex(html);
  if (/member\.html/.test(html)) throw new Error(`build-free-site: ${name} still links to member.html`);
  return html;
}

function headersFile(vercel) {
  const lines = [];
  for (const h of vercel.headers) {
    if (/^\/(home|account|member)\.js$/.test(h.source)) continue;
    const pattern = h.source === "/(.*)" ? "/*" : h.source.replace("/(.*)", "/*");
    lines.push(pattern);
    for (const { key, value } of h.headers) {
      // Cloudflare drops header lines over 2,000 characters. The JSON-LD hashes
      // are what make Vercel's CSP long; JSON-LD is data, never run as script,
      // so the free site's CSP leaves them out and stays short.
      const v = key === "Content-Security-Policy" ? value.replace(/'sha256-[A-Za-z0-9+/=]+' /g, "") : value;
      lines.push(`  ${key}: ${v}`);
    }
  }
  for (const f of ["/waitlist.js", "/spry-preview.js"]) lines.push(f, "  Cache-Control: public, max-age=31536000, immutable");
  const tooLong = lines.find((l) => l.length > 2000);
  if (tooLong) throw new Error(`build-free-site: header line over 2,000 characters: ${tooLong.slice(0, 60)}`);
  return lines.join("\n") + "\n";
}

function redirectsFile(vercel) {
  // Cloudflare already maps /page ↔ page.html, so only the true aliases move over.
  return vercel.redirects
    .filter((r) => r.destination !== `${r.source}.html`)
    .map((r) => `${r.source} ${r.destination.replace(/\.html$/, "")} ${r.permanent ? 301 : 302}`)
    .join("\n") + "\n";
}

async function main() {
  await rm(out, { recursive: true, force: true });
  await mkdir(out, { recursive: true });
  await cp(pub, out, { recursive: true });
  for (const f of DROP) await rm(path.join(out, f), { force: true });
  for (const name of (await readdir(out)).filter((n) => n.endsWith(".html"))) {
    const file = path.join(out, name);
    await writeFile(file, transformPage(name, await readFile(file, "utf8")));
  }
  await cp(path.join(root, "cloudflare", "waitlist.js"), path.join(out, "waitlist.js"));
  await cp(path.join(root, "cloudflare", "spry-preview.js"), path.join(out, "spry-preview.js"));
  const sitemap = await readFile(path.join(out, "sitemap.xml"), "utf8");
  await writeFile(path.join(out, "sitemap.xml"), sitemap.replace(/(<loc>https:\/\/ispry\.ai\/[a-z0-9-]+)\.html<\/loc>/g, "$1</loc>"));
  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  await writeFile(path.join(out, "_headers"), headersFile(vercel));
  await writeFile(path.join(out, "_redirects"), redirectsFile(vercel));
  console.log(`free site built in ${path.relative(root, out) || "."}`);
}

await main();
