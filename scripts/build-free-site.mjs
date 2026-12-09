#!/usr/bin/env node
// Build the free "Opening January 2027" site for Cloudflare Pages.
//   node scripts/build-free-site.mjs [outDir]   (default: dist-free)
// Copies public/, swaps the Spry chat for a waitlist (email + city only),
// removes sign-in and member pages, and writes Cloudflare _headers/_redirects
// from vercel.json. The Vercel site (public/) is not changed.

import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import path from "node:path";

const root = path.resolve(import.meta.dirname, "..");
const out = path.resolve(root, process.argv[2] || "dist-free");
const pub = path.join(root, "public");

// Pages and scripts that need sign-in or patient data. Not shipped.
const DROP = ["member.html", "member.js", "ops.html", "ops.js", "account.js", "intake-ui.js", "home.js", "vendor/supabase.min.js"];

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

const WAITLIST = `<p class="mono kicker" style="margin-top:18px">Opening January 2027</p>
  <div class="idle-start" id="idleStart">
    <div class="idle-composer">
      <form class="composer" id="waitlistForm" autocomplete="on" novalidate>
        <p class="intake-hint">iSpry opens to patients in January 2027. Join the waitlist and we'll email you on opening day.</p>
        <label class="mono" for="wlEmail">Email</label>
        <input id="wlEmail" name="email" type="email" inputmode="email" autocomplete="email" maxlength="254" required placeholder="you@example.com" style="width:100%;min-height:48px;font-size:17px;padding:0 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.25);color:inherit">
        <label class="mono" for="wlCity" style="margin-top:10px;display:block">Tennessee city or town (optional)</label>
        <input id="wlCity" name="city" type="text" autocomplete="address-level2" maxlength="80" placeholder="Jackson" style="width:100%;min-height:48px;font-size:17px;padding:0 14px;border-radius:12px;border:1px solid rgba(255,255,255,.18);background:rgba(0,0,0,.25);color:inherit">
        <input type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true" style="position:absolute;left:-9999px;width:1px;height:1px">
        <div class="comp-row" style="margin-top:12px">
          <div class="comp-note">Email and city only. Please don't send health details here.</div>
          <button class="btn" type="submit" id="waitlistBtn">Join the waitlist</button>
        </div>
        <p class="form-msg" id="waitlistMsg" role="status" aria-live="polite"></p>
      </form>
    </div>
  </div>
</section>`;

function transformIndex(html) {
  html = cutBetween(html, '<div class="idle-start" id="idleStart">', "</section>", WAITLIST, "hero chat");
  html = must(html,
    '<p class="lede">Create a free account, chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy.</p>',
    '<p class="lede">Chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy. Opening to Tennessee adults in January 2027.</p>',
    "hero lede");
  html = cutBetween(html, '<p class="mono chip-kicker">', '</div>\n    <aside class="doc-strip"', '<aside class="doc-strip"', "starter chips");
  html = html.replace(/\s*<span class="acct-chip" id="acctChip"[\s\S]*?<\/span>\n/, "\n");
  html = html.replace(/\s*<button class="btn btn-ghost" type="button" id="acctOpenBtn">Sign in<\/button>/, "");
  html = must(html, '<time class="desk" id="deskNow">Reviewed 24/7</time>', '<span class="desk" id="deskNow" data-clock="off">Opens January 2027</span>', "desk clock");
  html = html.replace(/>Start a \$75 visit</g, ">Join the waitlist<").replace(/>Become a member</g, ">Join the waitlist<");
  html = html.replace(/<script src="\/vendor\/supabase\.min\.js[^"]*"><\/script>\n?/, "");
  html = html.replace(/<script src="\/intake-ui\.js[^"]*"><\/script>\n?/, "");
  html = html.replace(/<script src="\/account\.js[^"]*"><\/script>\n?/, "");
  html = must(html, '<script src="/home.js?v=20261206b"></script>', '<script src="/waitlist.js?v=20261206"></script>', "home.js tag");
  if (/supabase|account\.js|home\.js|intake-ui|acctOpenBtn/.test(html)) throw new Error("build-free-site: sign-in code left in index.html");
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
  lines.push("/waitlist.js", "  Cache-Control: public, max-age=31536000, immutable");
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
  const sitemap = await readFile(path.join(out, "sitemap.xml"), "utf8");
  await writeFile(path.join(out, "sitemap.xml"), sitemap.replace(/(<loc>https:\/\/ispry\.ai\/[a-z0-9-]+)\.html<\/loc>/g, "$1</loc>"));
  const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
  await writeFile(path.join(out, "_headers"), headersFile(vercel));
  await writeFile(path.join(out, "_redirects"), redirectsFile(vercel));
  console.log(`free site built in ${path.relative(root, out) || "."}`);
}

await main();
