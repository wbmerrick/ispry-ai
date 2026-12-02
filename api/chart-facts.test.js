import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fitTaskDescription } from "./_lib/med-history.js";
import { redFlagChartLine, screenRedFlags } from "./_lib/red-flags.js";
import { spryTaskMetaLine, SPRY_PROMPT_VERSION, SPRY_SYSTEM_PROMPT } from "./spry.js";
import spry from "./spry.js";
import handoff from "./handoff.js";
import {
  screenForFiling,
  RX_PATHWAYS,
  ageOn,
  chartFactError,
  chiefConcernExcerpt,
  computeBmi,
  intakeChartSections,
  messagesForModel,
  normalizeAllergies,
  normalizeMedications,
  pharmacyRequired,
  redactIdentifiers,
} from "./_lib/chart-facts.js";

const root = path.join(import.meta.dirname, "..");
const NOW = Date.parse("2026-12-01T12:00:00Z");

const SUMMARY = [
  "Most likely: viral sore throat.",
  "Chief concern: \"sore throat for two days and it hurts to swallow\"",
  "Kidney disease: no",
  "Liver disease: no",
  "Past history: asthma as a child",
  "Height: 5 ft 6 in",
  "Weight: 180 lb",
  "Blood pressure: 128/82",
  "Prior treatment: salt-water gargles, helped a little",
  "Last visit or labs: clinic visit about 6 months ago, no recent labs",
  "Red flags negative: chest pain, trouble breathing, stiff neck",
  "Problem: Sore throat",
].join("\n");

function baseFacts(extra = {}) {
  return {
    summary: SUMMARY,
    intakeText: "Visit basics — Age: 38. Sex: Female (F). In Tennessee now: Yes.\n\nSore throat for two days.",
    sex: "female",
    dateOfBirth: "1988-06-15",
    now: NOW,
    allergies: "penicillin — rash",
    medications: "sertraline 50 mg daily; ibuprofen as needed; vitamin D",
    pregnancy: "not_pregnant",
    pharmacyName: "Riverside Pharmacy",
    pharmacyCity: "400 N Highland Ave, Jackson, TN",
    pharmacyPhone: "7315550142",
    callbackPhone: "7315550133",
    callbackWindow: "afternoon",
    pathway: "sore-throat",
    kind: "",
    ...extra,
  };
}

test("the task sections list the prescribing facts as patient-reported", () => {
  const sections = intakeChartSections(baseFacts());
  const plain = `${sections.safetyPlain}\n\n${sections.contextPlain}`;
  assert.match(plain, /Patient-reported safety facts \(not verified\)/);
  assert.match(plain, /Allergies: penicillin — rash/);
  assert.match(plain, /Pregnancy \/ breastfeeding: Not pregnant and not breastfeeding/);
  assert.match(plain, /Current medications, including OTC and supplements: sertraline 50 mg daily/);
  assert.match(plain, /Sex at birth: female/);
  assert.match(plain, /Date of birth: 1988-06-15 \(age 38\)/);
  assert.match(plain, /Kidney disease: no/);
  assert.match(plain, /Liver disease: no/);
  assert.match(plain, /Height: 5 ft 6 in/);
  assert.match(plain, /Weight: 180 lb/);
  assert.match(plain, /BMI: 29\.0 \(calculated from patient-reported height and weight, not verified\)/);
  assert.match(plain, /Blood pressure: 128\/82/);
  assert.match(plain, /Past history: asthma as a child/);
  assert.match(plain, /Prior treatment: salt-water gargles, helped a little/);
  assert.match(plain, /Last visit or labs: clinic visit about 6 months ago/);
  assert.match(plain, /Pertinent negatives: chest pain, trouble breathing, stiff neck/);
  assert.match(plain, /Chief concern \(patient's words\): sore throat for two days and it hurts to swallow/);
  assert.match(plain, /Preferred pharmacy: Riverside Pharmacy, 400 N Highland Ave, Jackson, TN, 731-555-0142/);
  assert.match(plain, /Best callback phone: 731-555-0133/);
  assert.match(plain, /Best time to call: Afternoon/);
  assert.doesNotMatch(plain, /GLP-1 safety|ED safety|Refill details/);
  assert.equal(ageOn("1988-06-15", NOW), 38);
  assert.equal(computeBmi("5 ft 6 in", "180 lb"), 29);
  assert.equal(computeBmi("70 in", "150 lb"), 21.5);
  assert.equal(computeBmi("167 cm", "70 kg"), 25.1);
  assert.equal(computeBmi("not sure", "180 lb"), null);
});

test("patient input is escaped in HTML and angle brackets are stripped from plain text", () => {
  const hostile = 'penicillin & "hives" <img src=x onerror=alert(1)>';
  const sections = intakeChartSections(baseFacts({
    allergies: hostile,
    pharmacyName: "Tom & Jerry <script>",
    summary: "Chief concern: cough <b>today</b> & \"worse\"\nProblem: Cough",
    intakeText: "",
  }));
  assert.match(sections.safetyHtml, /penicillin &amp; &quot;hives&quot; &lt;img src=x onerror=alert\(1\)&gt;/);
  assert.match(sections.contextHtml, /Tom &amp; Jerry &lt;script&gt;/);
  assert.match(sections.contextHtml, /cough &lt;b&gt;today&lt;\/b&gt; &amp; &quot;worse&quot;/);
  assert.doesNotMatch(sections.safetyHtml, /<img|<script/i);
  assert.doesNotMatch(sections.safetyPlain, /[<>]/);
  assert.match(sections.safetyPlain, /penicillin & "hives" img src=x onerror=alert\(1\)/);
  assert.equal(normalizeAllergies("nkda"), "No known drug allergies");
  assert.equal(normalizeAllergies("none"), "No known drug allergies");
  assert.equal(normalizeAllergies("penicillin — rash"), "penicillin — rash");
  assert.equal(normalizeMedications("none"), "None reported");
  assert.equal(normalizeMedications("ibuprofen"), "ibuprofen");
});

test("pathway questions are skipped unless that pathway applies", () => {
  const male = intakeChartSections(baseFacts({
    sex: "male",
    pregnancy: "",
    pathway: "",
    kind: "",
  }));
  assert.match(male.safetyPlain, /Pregnancy \/ breastfeeding: Not applicable \(sex at birth male\)/);
  assert.doesNotMatch(male.safetyPlain, /GLP-1 safety|ED safety|Refill details/);

  const gap = intakeChartSections(baseFacts({ pathway: "weight-loss", summary: "Problem: Weight loss" }));
  assert.match(gap.safetyPlain, /GLP-1 safety: Not recorded — confirm medullary thyroid cancer or MEN2/);
  assert.doesNotMatch(gap.safetyPlain, /ED safety|Refill details/);

  const ed = intakeChartSections(baseFacts({
    pathway: "ed",
    sex: "male",
    pregnancy: "",
    summary: "ED safety: nitrates — no; riociguat — no; exertional symptoms — no; stair tolerance — one flight\nProblem: Erectile dysfunction",
  }));
  assert.match(ed.safetyPlain, /ED safety: nitrates — no; riociguat — no/);
  assert.doesNotMatch(ed.safetyPlain, /GLP-1 safety/);

  const refill = intakeChartSections(baseFacts({
    pathway: "refill",
    summary: "Refill details: last prescriber — clinic on Highland; current dose — lisinopril 10 mg; last labs — March 2026\nProblem: Refill",
  }));
  assert.match(refill.safetyPlain, /Refill details: last prescriber — clinic on Highland/);
  assert.match(refill.safetyPlain, /current dose — lisinopril 10 mg/);
});

test("a chief-concern quote skips a screening blob that tripped a red flag", () => {
  const flagged = "My mother had medullary thyroid cancer. Phrase-not-for-the-chart alphaquartz.";
  assert.equal(chiefConcernExcerpt({ summary: "Problem: Sore throat", intakeText: flagged }), "");
  assert.equal(
    chiefConcernExcerpt({
      summary: "Chief concern: scratchy throat since yesterday",
      intakeText: flagged,
    }),
    "scratchy throat since yesterday",
  );
  assert.match(
    chiefConcernExcerpt({ summary: "", intakeText: "Sore throat for two days. No other issues." }),
    /Sore throat for two days/,
  );
});

test("required facts are enforced for prescribing pathways and skipped otherwise", () => {
  const ok = {
    allergies: "No known drug allergies",
    medications: "None",
    sex: "female",
    pregnancy: "not_pregnant",
    callbackWindow: "morning",
    pharmacyName: "Corner Drug",
    pharmacyCity: "Jackson",
    pharmacyPhone: "7315550199",
  };
  assert.equal(chartFactError(ok), "");
  assert.equal(chartFactError({ ...ok, sex: "male", pregnancy: "" }), "");
  assert.match(chartFactError({ ...ok, allergies: "" }), /allergies/i);
  assert.match(chartFactError({ ...ok, medications: "  " }), /medicines/i);
  assert.match(chartFactError({ ...ok, pregnancy: "" }), /pregnancy/i);
  assert.match(chartFactError({ ...ok, callbackWindow: "" }), /callback/i);
  assert.equal(pharmacyRequired("weight-loss", ""), true);
  assert.equal(pharmacyRequired("", "ed"), true);
  assert.equal(pharmacyRequired("sore-throat", ""), true);
  assert.equal(pharmacyRequired("", ""), false);
  assert.match(chartFactError({ ...ok, pathway: "weight-loss", pharmacyName: "" }), /pharmacy/i);
  assert.equal(chartFactError({ ...ok, pathway: "", kind: "", pharmacyName: "", pharmacyCity: "", pharmacyPhone: "" }), "");
  for (const id of ["weight-loss", "ed", "refill", "uti", "sore-throat", "sinus", "hair-loss", "sick"]) {
    assert.equal(RX_PATHWAYS.has(id), true);
  }
});

test("a shortened task keeps allergies ahead of the synopsis and lower safety lines", () => {
  const facts = baseFacts({
    summary: [
      SUMMARY,
      `Red flags negative: ${"denied symptom ".repeat(40)}UNIQUE_NEG`,
    ].join("\n"),
    pharmacyName: "UNIQUE_PHARMACY",
  });
  const sections = intakeChartSections(facts);
  const flag = redFlagChartLine(screenRedFlags("History of gallbladder disease."));
  const meta = spryTaskMetaLine("anthropic/claude-sonnet-4.6");
  const task = [
    "Spry AI intake — synopsis / differential for physician review (patient-reported, not verified)",
    flag,
    sections.safetyPlain,
    sections.contextPlain,
    `- Most likely: sore throat\n${"- filler detail\n".repeat(200)}UNIQUE_SYNOPSIS`,
    meta,
    "Medication history\n- lisinopril 10 mg — 1 tablet daily — active",
  ].join("\n\n");
  assert.ok(task.length > 2000);
  const fitted = fitTaskDescription(task, 2000);
  assert.ok(fitted.length <= 2000);
  assert.match(fitted, /Allergies: penicillin — rash/);
  assert.match(fitted, /Pregnancy \/ breastfeeding: Not pregnant and not breastfeeding/);
  assert.match(fitted, /Current medications, including OTC and supplements: sertraline/);
  assert.match(fitted, new RegExp(flag.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
  assert.match(fitted, /Spry metadata \(non-clinical\)/);
  assert.doesNotMatch(fitted, /UNIQUE_SYNOPSIS/);
  assert.equal((fitted.match(/Spry metadata \(non-clinical\):/g) || []).length, 1);
  assert.equal((fitted.match(/Deterministic red-flag screen/g) || []).length, 1);

  const tight = fitTaskDescription(task, 900);
  assert.ok(tight.length <= 900);
  assert.match(tight, /Allergies: penicillin — rash/);
  assert.match(tight, /Pregnancy \/ breastfeeding/);
  assert.doesNotMatch(tight, /UNIQUE_NEG/);
  assert.doesNotMatch(tight, /UNIQUE_PHARMACY/);
  assert.doesNotMatch(tight, /UNIQUE_SYNOPSIS/);
  assert.doesNotMatch(tight, /lisinopril/);
  const allergyAt = tight.indexOf("Allergies:");
  const pregAt = tight.indexOf("Pregnancy / breastfeeding:");
  assert.ok(allergyAt >= 0 && pregAt > allergyAt);
});

test("a past allergy reaction does not block filing, and a reaction happening now still does", () => {
  const past = screenForFiling({
    summary: "Problem: Sore throat for two days.",
    intakeText: "Sore throat since yesterday.",
    allergies: "Penicillin — anaphylaxis",
    medications: "ibuprofen",
    ageYears: 38,
  });
  assert.notEqual(past.outcome, "emergency");
  assert.ok(past.rules.includes("anaphylaxis-history"));
  const now = screenForFiling({
    summary: "Problem: Sore throat",
    intakeText: "",
    allergies: "My throat is closing right now",
    medications: "",
    ageYears: 38,
  });
  assert.equal(now.outcome, "emergency");
  assert.ok(now.rules.includes("anaphylaxis"));
  const story = screenForFiling({
    summary: "I am pregnant and bleeding heavily.",
    allergies: "No known drug allergies",
    ageYears: 34,
  });
  assert.equal(story.outcome, "emergency");
});

test("direct identifiers are removed from model messages and clinical text stays", () => {
  const raw = [
    "Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.",
    "Sore throat since Monday. I am pregnant. my name is Ada Lovelace.",
    "DOB: 1990-04-01. Call 731-555-0100 or 7315550199.",
    "Pharmacy: CVS, 12 Main St, Jackson.",
    "email ada@example.com. Address: 9 Oak Road.",
  ].join("\n");
  const out = redactIdentifiers(raw);
  assert.match(out, /Sore throat since Monday/);
  assert.match(out, /I am pregnant/);
  assert.match(out, /Age: 34/);
  assert.match(out, /Sex: Female/);
  assert.doesNotMatch(out, /1990-04-01/);
  assert.doesNotMatch(out, /731-555-0100|7315550199/);
  assert.doesNotMatch(out, /ada@example.com/);
  assert.doesNotMatch(out, /12 Main St|9 Oak Road/);
  assert.doesNotMatch(out, /Ada Lovelace/);
  assert.match(out, /\[removed\]/);
  const sent = messagesForModel([
    { role: "user", content: raw, pharmacy_name: "CVS", date_of_birth: "1990-04-01", phone: "7315550100" },
  ]);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].role, "user");
  assert.equal(Object.keys(sent[0]).sort().join(","), "content,role");
  assert.doesNotMatch(sent[0].content, /1990-04-01|7315550100|CVS/);
});

test("the Spry prompt asks for chart facts and the model call strips identifiers", { concurrency: false }, async () => {
  assert.equal(SPRY_PROMPT_VERSION, "spry-intake-2026-12-01");
  assert.match(SPRY_SYSTEM_PROMPT, /No known drug allergies/);
  assert.match(SPRY_SYSTEM_PROMPT, /Kidney disease/);
  assert.match(SPRY_SYSTEM_PROMPT, /Liver disease/);
  assert.match(SPRY_SYSTEM_PROMPT, /riociguat/);
  assert.match(SPRY_SYSTEM_PROMPT, /Red flags negative/);
  assert.match(SPRY_SYSTEM_PROMPT, /Chief concern/);
  assert.match(SPRY_SYSTEM_PROMPT, /over-the-counter/i);
  assert.match(SPRY_SYSTEM_PROMPT, /Do not ask for name, date of birth, phone, email, street address, or pharmacy/);
  assert.doesNotMatch(SPRY_SYSTEM_PROMPT, /HIPAA-compliant/i);
  const home = await readFile(path.join(root, "public", "home.js"), "utf8");
  assert.match(home, /Sex at birth/);
  assert.match(home, /name="allergies"/);
  assert.match(home, /name="medications"/);
  assert.match(home, /name="pregnancy"/);
  assert.match(home, /name="pharmacy_name"/);
  assert.match(home, /name="callback_window"/);
  assert.match(home, /Best callback phone/);
  assert.match(home, /history\.slice\(-48\)/);
  assert.match(home, /var payload = \{ messages: messagesForApi\(\) \}/);
  assert.match(home, /pharmacy_name: fd\.get\("pharmacy_name"\)/);
  assert.doesNotMatch(home, /payload\.pharmacy|payload\.date_of_birth|payload\.phone/);
  for (const id of RX_PATHWAYS) assert.match(home, new RegExp(id.replace("-", "\\-")));

  const prevKey = process.env.AI_GATEWAY_API_KEY;
  const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevTurn = process.env.TURNSTILE_SECRET_KEY;
  process.env.AI_GATEWAY_API_KEY = "gateway-test-key";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.TURNSTILE_SITE_KEY;
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    const body = typeof init?.body === "string" ? init.body : "";
    calls.push({ url: u, body });
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ada@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      }), { status: 200 });
    }
    if (u.includes("ai-gateway.vercel.sh")) {
      const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "Most likely: a sore throat." } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(payload, { status: 200 });
    }
    return new Response("no", { status: 404 });
  };
  try {
    const complaint = "Sore throat since Monday. DOB: 1990-04-01. Call 731-555-0100. Pharmacy: 12 Main St.";
    const res = await new Promise((resolve) => {
      const fake = {
        statusCode: 200,
        headers: {},
        chunks: [],
        setHeader(k, v) { this.headers[k] = v; },
        write(chunk) { this.chunks.push(Buffer.from(String(chunk))); },
        end(s) {
          if (s) this.chunks.push(Buffer.from(String(s)));
          resolve({ status: this.statusCode, raw: Buffer.concat(this.chunks).toString("utf8") });
        },
      };
      spry({
        method: "POST",
        url: "/api/spry",
        headers: {
          origin: "https://ispry.ai",
          authorization: `Bearer ${"q".repeat(40)}`,
          "x-forwarded-for": "203.0.113.90",
        },
        body: {
          messages: [{
            role: "user",
            content: `Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.\n\n${complaint}`,
          }],
        },
      }, fake);
    });
    assert.equal(res.status, 200);
    const gateway = calls.find((c) => c.url.includes("ai-gateway.vercel.sh"));
    assert.ok(gateway);
    assert.match(gateway.body, /Sore throat since Monday/);
    assert.match(gateway.body, /Age: 34/);
    assert.doesNotMatch(gateway.body, /1990-04-01/);
    assert.doesNotMatch(gateway.body, /731-555-0100/);
    assert.doesNotMatch(gateway.body, /12 Main St/);
  } finally {
    globalThis.fetch = realFetch;
    if (prevKey === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = prevKey;
    if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole;
    if (prevTurn === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevTurn;
  }
});

test("handoff files escaped patient-reported facts on the Akute task and not in email", { concurrency: false }, async () => {
  const prev = {
    AKUTE_API_KEY: process.env.AKUTE_API_KEY,
    AKUTE_USER_ID: process.env.AKUTE_USER_ID,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_TO: process.env.NOTIFY_TO,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
    AKUTE_MED_HISTORY: process.env.AKUTE_MED_HISTORY,
  };
  process.env.AKUTE_API_KEY = "akute-test";
  process.env.AKUTE_USER_ID = "owner-test";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  delete process.env.AKUTE_MED_HISTORY;
  process.env.RESEND_API_KEY = "re_test";
  process.env.NOTIFY_TO = "office@example.com";
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET", body: init.body || "" });
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ada@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      }), { status: 200 });
    }
    if (u.includes("/tasks")) return new Response(JSON.stringify({ id: "task_1" }), { status: 200 });
    if ((init.method || "GET") === "POST") return new Response(JSON.stringify({ id: "pt_1" }), { status: 200 });
    if (u.includes("api.resend.com")) return new Response(JSON.stringify({ id: "em" }), { status: 200 });
    return new Response(JSON.stringify([]), { status: 200 });
  };
  try {
    const res = await new Promise((resolve) => {
      const fake = {
        statusCode: 0,
        headers: {},
        body: "",
        setHeader(k, v) { this.headers[k] = v; },
        end(s) { this.body = s || ""; resolve(this); },
      };
      handoff({
        method: "POST",
        url: "/api/handoff",
        headers: {
          origin: "http://localhost:3000",
          authorization: `Bearer ${"b".repeat(40)}`,
          "x-forwarded-for": "203.0.113.91",
        },
        body: {
          first_name: "Ada",
          last_name: "Lovelace",
          date_of_birth: "1988-06-15",
          sex: "female",
          email: "ada@example.com",
          phone: "7315550133",
          allergies: 'penicillin & "hives"',
          medications: "sertraline 50 mg; vitamin D",
          pregnancy: "not_pregnant",
          pharmacy_name: "Riverside Pharmacy",
          pharmacy_city: "Jackson, TN",
          pharmacy_phone: "7315550142",
          callback_window: "afternoon",
          pathway: "sore-throat",
          summary: SUMMARY,
          intake_text: "My mother had medullary thyroid cancer. Phrase-not-for-the-chart alphaquartz.",
          in_tennessee: true,
          consent: true,
          after: "pay",
          plan: "visit",
        },
      }, fake);
    });
    assert.equal(res.statusCode, 200, res.body);
    const task = calls.find((c) => c.method === "POST" && c.url.includes("/tasks"));
    assert.ok(task);
    const description = JSON.parse(task.body).description;
    assert.match(description, /patient-reported, not verified/i);
    assert.match(description, /penicillin &amp; &quot;hives&quot;/);
    assert.match(description, /sertraline 50 mg/);
    assert.match(description, /Not pregnant and not breastfeeding/);
    assert.match(description, /1988-06-15/);
    assert.match(description, /Sex at birth/);
    assert.match(description, /Kidney disease/);
    assert.match(description, /Riverside Pharmacy/);
    assert.match(description, /731-555-0133|731-555-0142/);
    assert.match(description, /sore throat for two days/);
    assert.doesNotMatch(description, /alphaquartz|medullary/i);
    assert.doesNotMatch(description, /<img|<script/i);
    const mail = calls.find((c) => c.url.includes("api.resend.com"));
    assert.ok(mail);
    assert.doesNotMatch(mail.body, /penicillin|sertraline|Riverside|1988-06-15|731-555|hives|sore throat|alphaquartz/i);
    const src = await readFile(path.join(root, "api", "handoff.js"), "utf8");
    assert.match(src, /fitTaskDescription\(plain, 2000\)/);
    assert.doesNotMatch(src, /plain\.slice\(0,\s*2000\)/);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
