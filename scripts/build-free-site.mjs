#!/usr/bin/env node
// Build the free "Opening January 2027" site for Cloudflare Pages.
//   node scripts/build-free-site.mjs [outDir]   (default: dist-free)
// Copies public/, keeps the Spry chat as an anonymous preview (no account,
// nothing saved, ends at the waitlist), adds the waitlist (email + city only),
// removes sign-in and member pages, and writes Cloudflare _headers/_redirects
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

const WAITLIST = `<div class="waitlist-block" id="waitlistBlock" style="width:100%;max-width:900px;margin-top:18px;text-align:left">
    <p class="mono kicker">Opening January 2027</p>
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
</section>`;

const PREVIEW_HINT =
  '<p class="intake-hint" id="intakeHint" aria-live="polite">Try Spry now: no account, nothing saved. iSpry opens to patients in January 2027, and until then no physician sees this chat.</p>';

const LIT_CSS = ".waitlist-block.lit .composer{border-color:var(--acc);box-shadow:0 0 0 3px var(--acc-dim)}\n</style>";

function transformIndex(html) {
  // Spry stays, as an anonymous preview. Voice needs the paid speech route, so it goes.
  html = html.replace(/<p class="intake-hint" id="intakeHint"[^>]*>[\s\S]*?<\/p>/, PREVIEW_HINT);
  if (!html.includes(PREVIEW_HINT)) throw new Error("build-free-site: missing intake hint");
  html = html.replace(/\s*<button class="talk-btn"[\s\S]*?<\/button>/g, "");
  html = html.replace(/\s*<button class="icon-btn" type="button" id="speaker"[\s\S]*?<\/button>/, "");
  html = html.replace('placeholder="Tap Talk to speak, or type a reply"', 'placeholder="Type a reply, or tap an answer"');
  html = html.replace(/\s*<div class="voice-line" id="voiceLine"[\s\S]*?<\/div>\n/, "\n");
  html = cutBetween(html, '<div class="chat-dock" id="chatDock">', "</section>",
    html.slice(html.indexOf('<div class="chat-dock" id="chatDock">'), html.indexOf("</section>", html.indexOf('<div class="chat-dock" id="chatDock">'))).trimEnd() + "\n  " + WAITLIST,
    "chat dock");
  html = must(html, "</style>", LIT_CSS, "style block");
  html = must(html,
    '<p class="lede">Create a free account, chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy.</p>',
    '<p class="lede">Chat with Spry, then your physician reviews the summary and can send treatment to your pharmacy. Opening to Tennessee adults in January 2027.</p>',
    "hero lede");
  html = html.replace("Reviews Spry’s summary 24/7, decides the plan, and can send treatment to your pharmacy.",
    "From January 2027, reviews Spry’s summary, decides the plan, and can send treatment to your pharmacy.");
  html = html.replace(/\s*<span class="acct-chip" id="acctChip"[\s\S]*?<\/span>\n/, "\n");
  html = html.replace(/\s*<button class="btn btn-ghost" type="button" id="acctOpenBtn">Sign in<\/button>/, "");
  html = html.replace(/>Start a \$75 visit</g, ">Join the waitlist<").replace(/>Become a member</g, ">Join the waitlist<");
  html = html.replace(/<script src="\/vendor\/supabase\.min\.js[^"]*"><\/script>\n?/, "");
  html = html.replace(/<script src="\/account\.js[^"]*"><\/script>\n?/, "");
  if (!/<script src="\/intake-ui\.js[^"]*"><\/script>/.test(html)) throw new Error("build-free-site: missing intake-ui.js tag");
  html = must(html, '<script src="/home.js?v=20261206b"></script>',
    '<script src="/spry-preview.js?v=20261212"></script>\n<script src="/waitlist.js?v=20261212"></script>', "home.js tag");
  if (/supabase|account\.js|home\.js|acctOpenBtn|id="talk|id="speaker"/.test(html)) throw new Error("build-free-site: sign-in or voice code left in index.html");
  return html;
}

function transformPage(name, html) {
  html = html.replace(/<script defer src="\/_vercel\/insights\/script\.js"><\/script>\n?/g, "");
  // No physician reviews anything until opening day.
  html = html.replace(/<span>Reviewed 24\/7<\/span>/g, "<span>Opening January 2027</span>");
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
