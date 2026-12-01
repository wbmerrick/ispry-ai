// Headless smoke: real Turnstile test keys, then one siteverify for the whole chat.
// Not part of npm test (needs Chrome and a network call to Cloudflare).
//
//   node scripts/turnstile-session-smoke.mjs
//
// Sitekey 1x00000000000000000000AA and secret 1x0000000000000000000000000000000AA
// are Cloudflare's always-pass test widgets.

import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import puppeteer from "puppeteer-core";
import { verifyTurnstile } from "../api/_lib/turnstile.js";
import { applyHumanCookie, humanTokenFromRequest, verifyHumanSession } from "../api/_lib/human-session.js";

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..");
const publicDir = path.join(root, "public");
const SITEKEY = "1x00000000000000000000AA";
const SECRET = "1x0000000000000000000000000000000AA";
const USER = "11111111-1111-4111-8111-111111111111";

process.env.TURNSTILE_SITE_KEY = SITEKEY;
process.env.TURNSTILE_SECRET_KEY = SECRET;
delete process.env.SPRY_HUMAN_SECRET;

const realFetch = globalThis.fetch.bind(globalThis);
let siteverify = 0;
globalThis.fetch = async (url, init) => {
  if (String(url).includes("challenges.cloudflare.com/turnstile/v0/siteverify")) siteverify += 1;
  return realFetch(url, init);
};

const turns = [];
const vercel = JSON.parse(await readFile(path.join(root, "vercel.json"), "utf8"));
const csp = vercel.headers.find((h) => h.source === "/(.*)").headers.find((h) => h.key === "Content-Security-Policy").value;

function lastUser(messages) {
  const list = Array.isArray(messages) ? messages : [];
  for (let i = list.length - 1; i >= 0; i -= 1) {
    if (list[i] && list[i].role === "user") return String(list[i].content || "");
  }
  return "";
}

function replyFor(text) {
  if (/Fever,\s*Cough/.test(text)) return "Are you pregnant or breastfeeding?";
  if (/not pregnant or breastfeeding/i.test(text)) {
    return "[READY]\nProblem: sore throat\nMost likely a short viral illness. Not a diagnosis.";
  }
  return "Any of these today?\n[CHECK: Fever | Cough | Sore throat]";
}

const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".webp": "image/webp",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".vtt": "text/vtt; charset=utf-8",
  ".xml": "application/xml",
  ".txt": "text/plain; charset=utf-8",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};

function send(res, status, body, headers = {}) {
  res.writeHead(status, { "Cache-Control": "no-store", ...headers });
  res.end(body);
}

const server = createServer(async (req, res) => {
  const url = new URL(req.url || "/", "http://127.0.0.1");
  if (url.pathname === "/api/auth-config") {
    return send(res, 200, JSON.stringify({ configured: false, turnstile_site_key: SITEKEY }), {
      "Content-Type": "application/json; charset=utf-8",
    });
  }
  if (url.pathname === "/api/checkout") {
    return send(res, 200, JSON.stringify({ signup_url: "", portal_url: "", visit_url: "", visit_mode: "unconfigured" }), {
      "Content-Type": "application/json; charset=utf-8",
    });
  }
  if (url.pathname === "/api/spry" && req.method === "POST") {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { /* empty */ }
    const text = lastUser(body.messages);
    const session = verifyHumanSession(humanTokenFromRequest(req), USER);
    let fresh = false;
    if (!session.ok) {
      const human = await verifyTurnstile(body.turnstile_token, "127.0.0.1");
      if (!human.ok) {
        return send(res, 403, JSON.stringify({ error: "bot_check" }), { "Content-Type": "application/json; charset=utf-8" });
      }
      fresh = true;
      applyHumanCookie({ setHeader: (k, v) => res.setHeader(k, v) }, req, USER);
    }
    turns.push({
      fresh,
      hadToken: Boolean(body.turnstile_token),
      hadCookie: Boolean(humanTokenFromRequest(req)),
      text: text.slice(0, 180),
    });
    return send(res, 200, replyFor(text), { "Content-Type": "text/plain; charset=utf-8" });
  }
  let filePath = url.pathname === "/" ? "/index.html" : decodeURIComponent(url.pathname);
  if (filePath.includes("..")) return send(res, 400, "bad path");
  const abs = path.join(publicDir, filePath);
  try {
    const data = await readFile(abs);
    const ext = path.extname(abs).toLowerCase();
    const headers = { "Content-Type": TYPES[ext] || "application/octet-stream" };
    if (ext === ".html") headers["Content-Security-Policy"] = csp;
    return send(res, 200, data, headers);
  } catch {
    return send(res, 404, "not found");
  }
});

await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
const port = server.address().port;
const base = `http://127.0.0.1:${port}/`;
const browser = await puppeteer.launch({
  executablePath: process.env.CHROME_PATH || "/usr/local/bin/google-chrome",
  headless: true,
  args: ["--no-sandbox", "--disable-dev-shm-usage", "--disable-gpu"],
});

const problems = [];
function check(cond, message) {
  if (!cond) problems.push(message);
}

try {
  const page = await browser.newPage();
  const logs = [];
  page.on("console", (msg) => logs.push(`${msg.type()}: ${msg.text()}`));
  page.on("pageerror", (err) => logs.push(`pageerror: ${err.message}`));
  await page.goto(base, { waitUntil: "networkidle0", timeout: 30000 });

  const voice = await page.$eval("#speaker", (el) => ({
    pressed: el.getAttribute("aria-pressed"),
    label: el.getAttribute("aria-label"),
    title: el.getAttribute("title"),
    on: el.classList.contains("speak-on"),
  }));
  check(voice.pressed === "false" && voice.on === false, `voice started on: ${JSON.stringify(voice)}`);
  check(/off/i.test(voice.label) && /off/i.test(voice.title), `voice toggle is not obvious: ${JSON.stringify(voice)}`);

  await page.waitForFunction(() => window.IspryAccount && window.IspryAccount.turnstileEnabled && window.IspryAccount.turnstileEnabled(), { timeout: 15000 });
  await page.evaluate(() => {
    const acct = window.IspryAccount;
    acct.get = () => ({ first_name: "Ada", last_name: "Patient", sex: "female", age: 34, in_tennessee: true, email: "ada@example.com" });
    acct.accessToken = async () => "x".repeat(40);
    acct.hasSession = () => true;
    acct.visitBasicsLine = () => "Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.";
  });

  await page.type("#qIdle", "Sore throat");
  await page.click("#composerIdle button[type=submit]");
  await page.waitForSelector(".qnone", { timeout: 45000 });
  await page.click("#speaker");
  const voiceOn = await page.evaluate(() => ({
    pressed: document.getElementById("speaker").getAttribute("aria-pressed"),
    stored: localStorage.getItem("spry_voice"),
  }));
  check(voiceOn.pressed === "true" && voiceOn.stored === "1", `voice toggle did not stick: ${JSON.stringify(voiceOn)}`);
  await page.click("#speaker");
  const voiceOff = await page.evaluate(() => localStorage.getItem("spry_voice"));
  check(voiceOff === "0", `voice did not turn back off (stored ${voiceOff})`);
  check(siteverify === 1, `expected 1 siteverify after the first turn, saw ${siteverify}`);
  check(turns.length === 1 && turns[0].fresh === true && turns[0].hadToken === true, `first turn was not a fresh check: ${JSON.stringify(turns)}`);

  await page.click(".qnone");
  await new Promise((r) => setTimeout(r, 400));
  const afterNone = await page.$eval(".qnone", (el) => el.getAttribute("aria-pressed"));
  check(afterNone === "true", `None of these did not toggle (aria-pressed=${afterNone})`);
  check(turns.length === 1, `None of these sent immediately (${turns.length} turns)`);

  await page.click(".qbtn:not(.qnone):not(.qsend)");
  const feverPressed = await page.evaluate(() => {
    const fever = [...document.querySelectorAll(".qbtn")].find((b) => b.textContent === "Fever");
    const none = document.querySelector(".qnone");
    return { fever: fever && fever.getAttribute("aria-pressed"), none: none && none.getAttribute("aria-pressed") };
  });
  check(feverPressed.fever === "true" && feverPressed.none === "false", `None did not clear when Fever was chosen: ${JSON.stringify(feverPressed)}`);
  await page.evaluate(() => {
    const cough = [...document.querySelectorAll(".qbtn")].find((b) => b.textContent === "Cough");
    cough.focus();
    cough.click();
  });
  await page.keyboard.press("Tab");
  await page.click(".qsend");
  await page.waitForFunction(() => /pregnant or breastfeeding/i.test(document.body.innerText), { timeout: 15000 });
  check(turns.length === 2, `chip Send did not submit once (${turns.length} turns)`);
  check(/Fever, Cough/.test(turns[1].text), `combined chip text missing: ${turns[1] && turns[1].text}`);
  check(turns[1].hadToken === false && turns[1].hadCookie === true, `second turn did not reuse the session: ${JSON.stringify(turns[1])}`);
  check(siteverify === 1, `siteverify ran again on the chip send (${siteverify})`);

  await page.type("#q", "Not pregnant or breastfeeding");
  await page.click("#composer button[type=submit]");
  await page.waitForSelector("button", { timeout: 15000 });
  await page.waitForFunction(() => [...document.querySelectorAll("button")].some((b) => /One visit/.test(b.textContent)), { timeout: 15000 });
  check(turns.length === 3 && turns[2].hadToken === false, `third turn rechecked Turnstile: ${JSON.stringify(turns[2])}`);
  check(siteverify === 1, `siteverify count after three turns is ${siteverify}`);

  await page.reload({ waitUntil: "domcontentloaded" });
  await page.waitForFunction(() => {
    const text = document.body.innerText || "";
    const visit = [...document.querySelectorAll("button")].some((b) => /One visit/.test(b.textContent));
    return /Sore throat/.test(text) && /Not pregnant or breastfeeding/.test(text) && visit;
  }, { timeout: 15000 });
  check(siteverify === 1, `reload triggered another siteverify (${siteverify})`);

  const visit = await page.evaluateHandle(() => [...document.querySelectorAll("button")].find((b) => /One visit/.test(b.textContent)));
  await visit.asElement().click();
  await page.waitForSelector(".handoff [name=pregnancy]", { timeout: 10000 });
  const prefill = await page.evaluate(() => {
    const form = document.querySelector(".handoff");
    const sex = form.querySelector("[name=sex]");
    const preg = form.querySelector("[name=pregnancy]");
    const wrap = form.querySelector(".preg-wrap");
    return {
      sex: sex.value,
      pregnancy: preg.value,
      hidden: wrap.hidden,
      live: wrap.classList.contains("preg-live"),
      afterSex: Boolean(sex.compareDocumentPosition(preg) & Node.DOCUMENT_POSITION_FOLLOWING),
    };
  });
  check(prefill.sex === "female" && prefill.pregnancy === "not_pregnant", `chart did not prefill from chat: ${JSON.stringify(prefill)}`);
  check(prefill.hidden === false && prefill.live === true && prefill.afterSex === true, `pregnancy field was not obvious next to sex: ${JSON.stringify(prefill)}`);

  await page.select(".handoff [name=sex]", "male");
  const hiddenForMale = await page.$eval(".preg-wrap", (el) => el.hidden);
  check(hiddenForMale === true, "pregnancy stayed visible for male");
  await page.select(".handoff [name=sex]", "female");
  await page.evaluate(() => {
    const form = document.querySelector(".handoff");
    form.first_name.value = "Ada";
    form.last_name.value = "Patient";
    form.date_of_birth.value = "1990-04-01";
    form.email.value = "ada@example.com";
    form.phone.value = "7315550100";
    form.allergies.value = "No known drug allergies";
    form.medications.value = "None";
    form.callback_window.value = "morning";
    form.in_tennessee.checked = true;
    form.consent.checked = true;
    form.pregnancy.value = "";
  });
  await page.click(".handoff button[type=submit]");
  await new Promise((r) => setTimeout(r, 300));
  const invalid = await page.evaluate(() => {
    const active = document.activeElement;
    const msg = document.querySelector(".handoff .field-msg");
    const err = document.querySelector(".handoff .err");
    return {
      name: active && active.name,
      msg: msg ? msg.textContent : "",
      err: err ? err.textContent : "",
      invalid: active ? active.getAttribute("aria-invalid") : "",
    };
  });
  check(invalid.name === "pregnancy", `submit did not focus pregnancy (focused ${invalid.name})`);
  check(/pregnancy and breastfeeding/i.test(invalid.msg), `missing inline pregnancy message: ${invalid.msg}`);
  check(/pregnancy and breastfeeding/i.test(invalid.err), `missing form alert: ${invalid.err}`);

  const stored = await page.evaluate(() => sessionStorage.getItem("ispry_chat_v1") || "");
  check(stored.includes("Sore throat") && !stored.includes("ada@example.com"), "chat snapshot missing or stored an email");
  check(siteverify === 1, `final siteverify count is ${siteverify}`);

  console.log(JSON.stringify({
    ok: problems.length === 0,
    siteverify,
    turns: turns.map((t) => ({ fresh: t.fresh, hadToken: t.hadToken, hadCookie: t.hadCookie, text: t.text.replace(/\s+/g, " ").slice(0, 120) })),
    voice,
    prefill,
    invalid,
    problems,
    logs: logs.filter((line) => /error|turnstile|refused|blocked/i.test(line)).slice(0, 20),
  }, null, 2));
  if (problems.length) process.exitCode = 1;
} catch (err) {
  console.log(JSON.stringify({
    ok: false,
    threw: err.message,
    siteverify,
    turns,
    problems,
  }, null, 2));
  process.exitCode = 1;
} finally {
  await browser.close();
  server.close();
}
