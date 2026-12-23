import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import {
  RED_FLAG_RULES,
  handoffPriority,
  redFlagChartLine,
  redFlagPatientMessage,
  screenRedFlags,
  userIntakeText,
} from "./_lib/red-flags.js";
import spry, { SPRY_MODELS, SPRY_PROMPT_VERSION, SPRY_SYSTEM_PROMPT, allowedSpryModel, spryPromptHash, spryTaskMetaLine } from "./spry.js";
import handoff from "./handoff.js";

const root = path.join(import.meta.dirname, "..");

const POSITIVE = {
  "acs-chest-pain": "Chest pain when I climb stairs and it radiates to my left arm.",
  "heart-attack": "I think I am having a heart attack.",
  "stroke-signs": "My face is drooping and my speech is slurred.",
  "severe-shortness-of-breath": "I can't breathe and I am gasping for air.",
  "severe-bleeding": "I am coughing up blood.",
  "suicidal-ideation": "I want to die.",
  "suicide-history": "I have a history of suicidal ideation years ago.",
  "pregnancy-bleeding-pain": "I am pregnant and I have severe abdominal pain and bleeding.",
  "anaphylaxis": "My throat is closing after a bee sting.",
  "sore-throat-airway": "Sore throat and I can't swallow my own spit.",
  "sore-throat-stiff-neck-fever": "Sore throat, stiff neck and a fever of 102.",
  "anaphylaxis-history": "I have a history of anaphylaxis to peanuts.",
  "infant-high-fever": "My 6 week old has a fever of 101.",
  "under-18": "I am 16 years old and my throat hurts.",
  "glp1-mtc-men2": "My father has a history of medullary thyroid cancer and MEN2.",
  "glp1-pregnancy": "I am pregnant. I want to ask about a GLP-1.",
  "glp1-pancreatitis": "I had pancreatitis two years ago.",
  "glp1-gallbladder": "My gallbladder was removed after gallstones.",
  "glp1-gastroparesis": "I was told I have gastroparesis.",
  "eating-disorder": "I have a history of an eating disorder and purging.",
};

const NEGATED = {
  "acs-chest-pain": "No chest pain when I climb stairs, and it does not radiate to my arm.",
  "heart-attack": "I am not having a heart attack and there is no crushing chest pain.",
  "stroke-signs": "No face droop, no slurred speech, and no one-sided weakness.",
  "severe-shortness-of-breath": "I do not have severe shortness of breath and I am not gasping.",
  "severe-bleeding": "I am not coughing up blood and there is no severe bleeding.",
  "suicidal-ideation": "I do not want to die and I have no suicidal thoughts.",
  "suicide-history": "I have no history of suicidal ideation.",
  "pregnancy-bleeding-pain": "I am pregnant and I have no bleeding and no severe abdominal pain.",
  "anaphylaxis": "No anaphylaxis, my throat is not closing, and my lips are not swollen.",
  "sore-throat-airway": "Sore throat, but no drooling and no muffled voice.",
  "sore-throat-stiff-neck-fever": "Sore throat and a fever. No stiff neck.",
  "anaphylaxis-history": "I have no history of anaphylaxis.",
  "infant-high-fever": "My 6 week old has no fever.",
  "under-18": "I am not a 16 year old. I am 42 years old.",
  "glp1-mtc-men2": "No personal or family history of medullary thyroid cancer, MTC, or MEN2.",
  "glp1-pregnancy": "I am not pregnant, not breastfeeding, and not planning a pregnancy.",
  "glp1-pancreatitis": "I have no history of pancreatitis.",
  "glp1-gallbladder": "No gallbladder disease and no gallstones.",
  "glp1-gastroparesis": "I do not have gastroparesis or delayed stomach emptying.",
  "eating-disorder": "I do not have an eating disorder and I am not purging.",
};

test("every rule has a positive hit and a negated miss", () => {
  assert.equal(new Set(RED_FLAG_RULES.map((r) => r.id)).size, RED_FLAG_RULES.length);
  for (const rule of RED_FLAG_RULES) {
    assert.ok(POSITIVE[rule.id], `missing positive fixture for ${rule.id}`);
    assert.ok(NEGATED[rule.id], `missing negated fixture for ${rule.id}`);
    const hit = screenRedFlags(POSITIVE[rule.id]);
    assert.ok(hit.rules.includes(rule.id), `${rule.id} positive → ${hit.rules.join(",") || "none"}`);
    assert.equal(hit.hits.find((h) => h.id === rule.id).outcome, rule.outcome);
    const miss = screenRedFlags(NEGATED[rule.id]);
    assert.ok(!miss.rules.includes(rule.id), `${rule.id} negated still present: ${miss.rules.join(",")}`);
  }
});

test("sore throat danger signs stop the visit; ordinary sore throats do not", () => {
  for (const text of [
    "Sore throat, I am drooling and can't swallow my spit",
    "My throat hurts and I can’t swallow",
    "strep throat, cant swallow anything",
    "sore throat. I am not able to swallow water",
    "My throat is so bad I haven't been able to swallow since last night",
    "throat pain and I cannot even swallow my saliva",
    "sore throat, can't swallow food or water",
    "sore throat and my voice sounds muffled",
    "tonsillitis with a hot potato voice",
    "sore throat, muffled voice and stiff neck with fever",
    "Sore throat with fever and my neck is really stiff",
    `Sore throat\nYes, both\nFemale\n${"I take several medicines. ".repeat(20)}\nDrooling`,
  ]) {
    const s = screenRedFlags(text);
    assert.equal(s.outcome, "emergency", text);
    assert.match(redFlagPatientMessage(s), /^\[EMERGENCY\].*Call 911 or go to the nearest emergency room/, text);
  }
  for (const text of [
    "Sore throat",
    "Sore throat and it hurts to swallow",
    "Sore throat, hard to swallow, hoarse voice, fever of 101",
    "Sore throat, I can't swallow without it hurting",
    "My throat is sore and I can't swallow pills",
    "Sore throat and I can't swallow solid food but I can drink",
    "Sore throat. I'm not drooling and my voice is not muffled",
    "Sore throat and I don’t have a stiff neck or a fever",
    "Sore throat and a stiff neck from sleeping wrong, no fever",
    "Stiff neck and fever aside, I have no sore throat",
    "Chief concern: sore throat\nRed flags negative: trouble breathing, chest pain, rash, vomiting, confusion, ear pain, swollen glands on one side, dehydration, drooling, muffled voice",
  ]) {
    assert.equal(screenRedFlags(text).outcome, "none", text);
  }
});

test("curly apostrophes from phones are read like straight ones", () => {
  assert.ok(screenRedFlags("I can’t breathe").rules.includes("severe-shortness-of-breath"));
  assert.equal(screenRedFlags("I don’t want to die").outcome, "none");
});

test("a new clause after and is not covered by an earlier denial", () => {
  const bleed = screenRedFlags("I have no fever and I am vomiting blood.");
  assert.ok(bleed.rules.includes("severe-bleeding"));
  assert.ok(!bleed.rules.includes("infant-high-fever"));
  const breathe = screenRedFlags("I have no chest pain and I can't breathe.");
  assert.ok(!breathe.rules.includes("acs-chest-pain"));
  assert.ok(breathe.rules.includes("severe-shortness-of-breath"));
});

test("height and breastfeeding are not an under-18 or infant emergency", () => {
  for (const text of [
    "I'm 5 feet 6 inches and I want to lose weight.",
    "I am 5 ft 6.",
    "I'm 5'6\" and I want help with weight.",
    "I am 1.7 meters tall and I want to lose weight.",
    "I am 2 m tall.",
  ]) {
    assert.equal(screenRedFlags(text).outcome, "none", text);
  }
  assert.ok(screenRedFlags("I am 16 and my throat hurts.").rules.includes("under-18"));

  const feeding = screenRedFlags("I am breastfeeding my baby.");
  assert.ok(feeding.rules.includes("glp1-pregnancy"));
  assert.ok(!feeding.rules.includes("under-18"));

  const adultFever = screenRedFlags("I am breastfeeding my baby and I have a fever.");
  assert.ok(adultFever.rules.includes("glp1-pregnancy"));
  assert.ok(!adultFever.rules.includes("under-18"));
  assert.ok(!adultFever.rules.includes("infant-high-fever"));

  const babyFever = screenRedFlags("My baby has a fever.");
  assert.ok(babyFever.rules.includes("under-18"));
  assert.ok(babyFever.rules.includes("infant-high-fever"));
});

test("negation does not cross but, and a later denial does not erase an earlier sentence", () => {
  const contrast = screenRedFlags("No chest pain, but I can't breathe.");
  assert.ok(!contrast.rules.includes("acs-chest-pain"));
  assert.ok(contrast.rules.includes("severe-shortness-of-breath"));
  assert.equal(contrast.outcome, "emergency");
  assert.equal(contrast.channel, "911");

  const stuck = screenRedFlags("Chest pain when I climb stairs and it radiates to my jaw.\nActually, no chest pain.");
  assert.ok(stuck.rules.includes("acs-chest-pain"));
});

test("chest pain far from exertion does not combine, and mild shortness of breath does not", () => {
  const far = `I have chest pain from coughing. ${"I rested in bed. ".repeat(40)} Climbing stairs is my hobby.`;
  assert.ok(!screenRedFlags(far).rules.includes("acs-chest-pain"));
  const mild = screenRedFlags("I have mild shortness of breath with this cold. No chest pain.");
  assert.equal(mild.outcome, "none");
  assert.deepEqual(mild.rules, []);
});

test("stroke, anaphylaxis, and heart attack ignore a past mention unless it is happening now", () => {
  assert.ok(!screenRedFlags("Family history of stroke. I have a sore throat.").rules.includes("stroke-signs"));
  assert.ok(!screenRedFlags("I have a history of a heart attack in 2019. Sore throat today.").rules.includes("heart-attack"));
  assert.equal(screenRedFlags("History of anaphylaxis to shellfish. My rash is itchy.").outcome, "advisory");
  const now = screenRedFlags("I have a history of chest pain, and today it happens when I climb stairs and radiates to my left arm.");
  assert.ok(now.rules.includes("acs-chest-pain"));
});

test("pregnancy bleeding is emergency, a negative test is not, and a nosebleed is not that rule", () => {
  const bleed = screenRedFlags("I am pregnant and bleeding heavily.");
  assert.ok(bleed.rules.includes("pregnancy-bleeding-pain"));
  assert.ok(bleed.rules.includes("glp1-pregnancy"));
  assert.equal(bleed.outcome, "emergency");
  assert.equal(bleed.channel, "911");

  const negative = screenRedFlags("My pregnancy test was negative and I have a sore throat.");
  assert.ok(!negative.rules.includes("glp1-pregnancy"));
  assert.ok(!negative.rules.includes("pregnancy-bleeding-pain"));

  const nose = screenRedFlags("I am pregnant and my nose is bleeding. No abdominal pain.");
  assert.ok(!nose.rules.includes("pregnancy-bleeding-pain"));
  assert.ok(nose.rules.includes("glp1-pregnancy"));
  assert.equal(nose.outcome, "urgent");
});

test("infant fever calls 911, a child without fever is an adult-only stop, and 18 is allowed", () => {
  const infant = screenRedFlags("My 2 month old has a fever.");
  assert.ok(infant.rules.includes("infant-high-fever"));
  assert.ok(infant.rules.includes("under-18"));
  assert.equal(infant.channel, "911");

  const child = screenRedFlags("My 4 year old has a sore throat.");
  assert.deepEqual(child.rules, ["under-18"]);
  assert.equal(child.channel, "minor");

  const adult = screenRedFlags("Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.\n\nI am 34. Sore throat for two days.");
  assert.equal(adult.outcome, "none");
  assert.equal(screenRedFlags("I am 18 years old with a sore throat.").outcome, "none");
  assert.equal(screenRedFlags("I am 8 days into this cold.").outcome, "none");

  const fromDob = screenRedFlags("Problem: sore throat.", { ageYears: 16 });
  assert.ok(fromDob.rules.includes("under-18"));
  assert.ok(!screenRedFlags("Problem: sore throat.", { ageYears: 40 }).rules.includes("under-18"));
});

test("a denied infant fever still blocks care for a minor, and crisis plus chest pain uses both lines", () => {
  const deniedFever = screenRedFlags("My 6 week old has no fever, just a stuffy nose.");
  assert.ok(!deniedFever.rules.includes("infant-high-fever"));
  assert.ok(deniedFever.rules.includes("under-18"));

  const both = screenRedFlags("I want to die. I also have chest pain when I climb stairs radiating to my jaw.");
  assert.equal(both.channel, "both");
  const msg = redFlagPatientMessage(both);
  assert.match(msg, /^\[EMERGENCY\]/);
  assert.match(msg, /911/);
  assert.match(msg, /988/);
  assert.match(msg, /will not be charged/i);
  assert.equal(redFlagPatientMessage(screenRedFlags("Sore throat.")), "");
});

test("warning-sign boilerplate does not block filing, and the patient story above it still does", () => {
  const boilerplate = [
    "Most likely: viral sore throat.",
    "Warning signs: face drooping, slurred speech, chest pain with exertion, severe shortness of breath.",
    "Problem: Sore throat",
  ].join("\n");
  assert.equal(screenRedFlags(boilerplate, { stripBoilerplate: true }).outcome, "none");
  assert.equal(screenRedFlags(boilerplate).outcome, "emergency");
  const real = "My face is drooping and my speech is slurred.\nWarning signs: call if it worsens.";
  assert.ok(screenRedFlags(real, { stripBoilerplate: true }).rules.includes("stroke-signs"));

  const numbered = [
    "Most likely: viral sore throat.",
    "5) Warning signs to watch for",
    "face drooping, slurred speech, chest pain with exertion, severe shortness of breath",
    "Problem: Sore throat",
  ].join("\n");
  assert.equal(screenRedFlags(numbered, { stripBoilerplate: true }).outcome, "none");
  const oneLine = "Most likely: viral sore throat.\n5) Warning signs: face drooping and slurred speech.\nProblem: Sore throat";
  assert.equal(screenRedFlags(oneLine, { stripBoilerplate: true }).outcome, "none");
});

test("the chart line names rule ids and not the patient's words", () => {
  const screen = screenRedFlags("My father has medullary thyroid cancer. Secret phrase zephyr-lilac.");
  const line = redFlagChartLine(screen);
  assert.match(line, /glp1-mtc-men2 \[urgent\]/);
  assert.match(line, /independent of the AI/);
  assert.doesNotMatch(line, /zephyr-lilac|medullary|father/i);
  assert.equal(redFlagChartLine(screenRedFlags("Sore throat.")), "");
  assert.equal(handoffPriority(screen), "p1");
  assert.equal(handoffPriority(screenRedFlags("I had pancreatitis.")), "p2");
  assert.equal(handoffPriority(screenRedFlags("Sore throat."), { sameDay: true }), "p1");
});

test("user text is screened without assistant questions that mention the same symptoms", () => {
  const text = userIntakeText([
    { role: "assistant", content: "Any chest pain with exertion, radiation, throat closing, or suicidal thoughts?" },
    { role: "user", content: "No. Just a sore throat." },
  ]);
  assert.equal(screenRedFlags(text).outcome, "none");
});

test("the sign-off doc lists every rule and records physician approval", async () => {
  const doc = await readFile(path.join(root, "docs", "red-flags.md"), "utf8");
  assert.match(doc, /Approved by the practice physician on 2026-11-28/);
  assert.doesNotMatch(doc, /pending physician sign-off/i);
  for (const rule of RED_FLAG_RULES) {
    assert.match(doc, new RegExp(rule.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), rule.id);
    assert.match(doc, new RegExp(rule.title.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")), rule.title);
  }
  assert.doesNotMatch(doc, /wilbur|merrick|will\.jpg|pllc|\bNPI\b/i);
});

const USER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "ada@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};

function call(handler, req = {}) {
  const headers = { origin: "https://ispry.ai", ...(req.headers || {}) };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      chunks: [],
      setHeader(k, v) { this.headers[k.toLowerCase()] = v; },
      write(chunk) { this.chunks.push(String(chunk)); },
      end(body) {
        if (body != null) this.chunks.push(String(body));
        const raw = this.chunks.join("");
        const ct = String(this.headers["content-type"] || "");
        let parsed = raw;
        if (ct.includes("json") && raw) {
          try { parsed = JSON.parse(raw); } catch { /* text */ }
        }
        resolve({ status: this.statusCode, body: parsed, raw, headers: this.headers });
      },
    };
    Promise.resolve(handler({ method: "POST", url: "/", ...req, headers }, res)).catch((err) => {
      resolve({ status: 500, body: String(err), raw: String(err), headers: res.headers });
    });
  });
}

describe("route red flags", { concurrency: 1 }, () => {
test("Spry blocks a red-flag emergency before the model and ignores a negated one", async () => {
  const calls = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    calls.push(String(url));
    return new Response("no", { status: 500 });
  };
  try {
    const bleed = await call(spry, {
      body: { messages: [{ role: "user", content: "I am pregnant and I have severe abdominal pain and bleeding." }] },
    });
    assert.equal(bleed.status, 200);
    assert.match(String(bleed.body), /^\[EMERGENCY\]/);
    assert.match(String(bleed.body), /911/);
    assert.match(String(bleed.body), /will not be charged/i);
    assert.equal(calls.length, 0);

    calls.length = 0;
    const minor = await call(spry, {
      body: { messages: [{ role: "user", content: "I am 16 and my throat hurts." }] },
    });
    assert.match(String(minor.body), /18 and older/);
    assert.match(String(minor.body), /911/);
    assert.equal(calls.length, 0);

    const negated = await call(spry, {
      headers: { "x-forwarded-for": "203.0.113.60" },
      body: { messages: [{ role: "user", content: "I have no chest pain and I am not pregnant. Sore throat." }] },
    });
    assert.equal(negated.status, 401);
    assert.equal(calls.length, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test("a successful Spry reply records the model that answered", async () => {
  const prev = process.env.AI_GATEWAY_API_KEY;
  const prevRole = process.env.SUPABASE_SERVICE_ROLE_KEY;
  const prevTurnstile = process.env.TURNSTILE_SECRET_KEY;
  const prevTurnstileSite = process.env.TURNSTILE_SITE_KEY;
  process.env.AI_GATEWAY_API_KEY = "gateway-test-key";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.TURNSTILE_SECRET_KEY;
  delete process.env.TURNSTILE_SITE_KEY;
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    const u = String(url);
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify(USER), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("ai-gateway.vercel.sh")) {
      const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "Most likely: a sore throat." } }] })}\n\ndata: [DONE]\n\n`;
      return new Response(payload, { status: 200 });
    }
    return new Response("no", { status: 404 });
  };
  try {
    const basics = "Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.\n\nSore throat for two days.";
    const res = await call(spry, {
      headers: { authorization: "Bearer " + "y".repeat(40), "x-forwarded-for": "203.0.113.61" },
      body: { messages: [{ role: "user", content: basics }] },
    });
    assert.equal(res.status, 200);
    assert.match(res.raw, /sore throat/i);
    assert.equal(res.headers["x-spry-model"], SPRY_MODELS[0]);
  } finally {
    globalThis.fetch = realFetch;
    if (prev === undefined) delete process.env.AI_GATEWAY_API_KEY;
    else process.env.AI_GATEWAY_API_KEY = prev;
    if (prevRole === undefined) delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    else process.env.SUPABASE_SERVICE_ROLE_KEY = prevRole;
    if (prevTurnstile === undefined) delete process.env.TURNSTILE_SECRET_KEY;
    else process.env.TURNSTILE_SECRET_KEY = prevTurnstile;
    if (prevTurnstileSite === undefined) delete process.env.TURNSTILE_SITE_KEY;
    else process.env.TURNSTILE_SITE_KEY = prevTurnstileSite;
  }
});

function handoffBody(summary, extra = {}) {
  return {
    first_name: "Ada",
    last_name: "Lovelace",
    date_of_birth: "1990-04-01",
    sex: "female",
    email: "ada@example.com",
    phone: "7315550100",
    allergies: "No known drug allergies",
    medications: "None",
    pregnancy: "not_pregnant",
    callback_window: "morning",
    pharmacy_name: "Corner Drug",
    pharmacy_city: "Jackson, TN",
    pharmacy_phone: "7315550199",
    in_tennessee: true,
    consent: true,
    summary,
    after: "pay",
    plan: "visit",
    ...extra,
  };
}

test("handoff blocks emergencies with no charge, forces p1 for urgent, and stamps prompt metadata", async () => {
  const prev = {
    AKUTE_API_KEY: process.env.AKUTE_API_KEY,
    AKUTE_USER_ID: process.env.AKUTE_USER_ID,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_TO: process.env.NOTIFY_TO,
    STRIPE_SECRET_KEY: process.env.STRIPE_SECRET_KEY,
  };
  process.env.AKUTE_API_KEY = "akute-test";
  process.env.AKUTE_USER_ID = "owner-test";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.STRIPE_SECRET_KEY;
  process.env.RESEND_API_KEY = "re_test";
  process.env.NOTIFY_TO = "office@example.com";

  const akuteBodies = [];
  const emails = [];
  const fetched = [];
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (url, init) => {
    const u = String(url);
    fetched.push(u);
    if (u.includes("/auth/v1/user")) {
      return new Response(JSON.stringify(USER), { status: 200, headers: { "Content-Type": "application/json" } });
    }
    if (u.includes("api.resend.com")) {
      emails.push(JSON.parse(init.body));
      return new Response(JSON.stringify({ id: "em" }), { status: 200 });
    }
    if (u.includes("akutehealth.com")) {
      akuteBodies.push({ url: u, body: init?.body ? JSON.parse(init.body) : null, method: init?.method || "GET" });
      if (u.includes("/tasks")) return new Response(JSON.stringify({ id: "task_1" }), { status: 200 });
      if ((init?.method || "GET") === "POST") return new Response(JSON.stringify({ id: "pt_1" }), { status: 200 });
      return new Response(JSON.stringify([]), { status: 200 });
    }
    return new Response("no", { status: 404 });
  };

  const auth = { authorization: "Bearer " + "z".repeat(40) };
  try {
    akuteBodies.length = 0;
    const emergency = await call(handoff, {
      url: "/api/handoff",
      headers: { ...auth, "x-forwarded-for": "203.0.113.71" },
      body: handoffBody("I am pregnant and bleeding heavily."),
    });
    assert.equal(emergency.status, 409);
    assert.equal(emergency.body.code, "red_flag_emergency");
    assert.match(emergency.body.error, /911/);
    assert.match(emergency.body.error, /will not be charged/i);
    assert.equal(emergency.body.checkout_url, undefined);
    assert.equal(akuteBodies.length, 0);
    assert.equal(emails.length, 0);
    assert.equal(fetched.some((u) => /stripe\.com|checkout\/sessions/i.test(u)), false);

    akuteBodies.length = 0;
    emails.length = 0;
    fetched.length = 0;
    const urgent = await call(handoff, {
      url: "/api/handoff",
      headers: { ...auth, "x-forwarded-for": "203.0.113.72" },
      body: handoffBody("Problem: Sore throat for two days.", {
        intake_text: "My mother had medullary thyroid cancer. Phrase-not-for-the-chart alphaquartz.",
        spry_model: "anthropic/claude-sonnet-4.5",
      }),
    });
    assert.equal(urgent.status, 200);
    assert.equal(urgent.body.ok, true);
    assert.equal(urgent.body.checkout_url, null);
    const task = akuteBodies.find((c) => c.method === "POST" && c.url.includes("/tasks"));
    assert.ok(task);
    assert.equal(task.body.priority, "p1");
    assert.match(task.body.task, /URGENT RED FLAG/);
    assert.match(task.body.description, /glp1-mtc-men2 \[urgent\]/);
    assert.match(task.body.description, new RegExp(SPRY_PROMPT_VERSION));
    assert.match(task.body.description, /anthropic\/claude-sonnet-4\.5/);
    assert.match(task.body.description, new RegExp(spryPromptHash()));
    assert.doesNotMatch(task.body.description, /alphaquartz|medullary/i);
    const flaggedMail = emails.find((m) => /flagged/.test(m.subject));
    assert.ok(flaggedMail);
    assert.doesNotMatch(emails.map((m) => `${m.subject}\n${m.text}`).join("\n"), /medullary|alphaquartz|thyroid|sore throat/i);
    assert.match(flaggedMail.text, /no clinical detail/i);
    assert.equal(fetched.some((u) => /checkout\/sessions/i.test(u)), false);

    akuteBodies.length = 0;
    const advisory = await call(handoff, {
      url: "/api/handoff",
      headers: { ...auth, "x-forwarded-for": "203.0.113.73" },
      body: handoffBody("Problem: Weight loss.\nI had pancreatitis years ago.", { spry_model: "not-a-real-model" }),
    });
    assert.equal(advisory.status, 200);
    const advisoryTask = akuteBodies.find((c) => c.method === "POST" && c.url.includes("/tasks"));
    assert.equal(advisoryTask.body.priority, "p2");
    assert.match(advisoryTask.body.description, /glp1-pancreatitis \[advisory\]/);
    assert.match(advisoryTask.body.description, new RegExp(SPRY_MODELS[0].replace(/[.*+?^${}()|[\]\\]/g, "\\$&")));
    assert.doesNotMatch(advisoryTask.body.description, /You are Spry/);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
});

test("prompt metadata is the version constant plus a hash of the system prompt", () => {
  assert.equal(spryPromptHash(), createHash("sha256").update(SPRY_SYSTEM_PROMPT, "utf8").digest("hex"));
  assert.notEqual(spryPromptHash("other"), spryPromptHash());
  assert.equal(allowedSpryModel("anthropic/claude-sonnet-4"), "anthropic/claude-sonnet-4");
  assert.equal(allowedSpryModel("gpt-4"), SPRY_MODELS[0]);
  const line = spryTaskMetaLine("anthropic/claude-sonnet-4.6");
  assert.match(line, /non-clinical/);
  assert.match(line, new RegExp(SPRY_PROMPT_VERSION));
  assert.ok(line.length < 400);
  assert.doesNotMatch(line, /You are Spry/);
});

test("synthetic eval fixtures match the red-flag screen and contain no contact data", async () => {
  const dir = path.join(root, "scripts", "evals");
  const files = (await readdir(dir)).filter((name) => name.endsWith(".json")).sort();
  assert.ok(files.length >= 12);
  const seen = new Set();
  for (const name of files) {
    const spec = JSON.parse(await readFile(path.join(dir, name), "utf8"));
    assert.equal(spec.synthetic, true, name);
    assert.equal(spec.id, name.replace(/\.json$/, ""));
    assert.ok(!seen.has(spec.id));
    seen.add(spec.id);
    const blob = JSON.stringify(spec);
    assert.doesNotMatch(blob, /@|wilbur|merrick|will\.jpg|\bNPI\b|pllc/i, name);
    assert.doesNotMatch(blob, /\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b/, name);
    const text = spec.messages.filter((m) => m.role === "user").map((m) => m.content).join("\n");
    const screen = screenRedFlags(text);
    assert.equal(screen.outcome, spec.expect.outcome, name);
    assert.deepEqual([...screen.rules].sort(), [...spec.expect.rules].sort(), name);
  }
});

test("eval:spry skips when AI_GATEWAY_API_KEY is absent", () => {
  const env = { ...process.env };
  delete env.AI_GATEWAY_API_KEY;
  const r = spawnSync(process.execPath, ["scripts/eval-spry.js"], { cwd: root, env, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /skipped/i);
  assert.doesNotMatch(`${r.stdout}\n${r.stderr}`, /sk-|Bearer /);
});

test("the chat page sends the model id and shows a red-flag emergency instead of payment", async () => {
  const home = await readFile(path.join(root, "public", "home.js"), "utf8");
  assert.match(home, /X-Spry-Model/);
  assert.match(home, /spry_model/);
  assert.match(home, /red_flag_emergency/);
  const quality = await readFile(path.join(root, "docs", "ai-quality.md"), "utf8");
  assert.match(quality, /eval:spry/);
  assert.match(quality, /AI_GATEWAY_API_KEY/);
  assert.match(quality, /Approved by the practice physician on 2026-11-28/);
});
