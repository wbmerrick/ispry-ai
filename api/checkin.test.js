import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import memberHandler, {
  CHECKIN_URGENT_MESSAGE,
  CHECKIN_WARNINGS,
  checkinTaskText,
  parseCheckin,
} from "./member.js";
import { GLP1_PHARMACY_CHOICES, intakeChartSections } from "./_lib/chart-facts.js";

const USER = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "member@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
};

function call(req) {
  const headers = { origin: "https://ispry.ai", ...(req.headers || {}) };
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      headers: {},
      setHeader(k, v) { this.headers[k] = v; },
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    memberHandler({ url: "/api/member", ...req, headers }, res);
  });
}

const BASE = {
  action: "checkin",
  weight_lb: "212.4",
  medication: "zepbound",
  dose: "5 mg weekly",
  missed: "none",
  side_effects: ["nausea", "constipation"],
  warnings: [],
  note: "Eating smaller meals.",
  in_tennessee: true,
};

async function withEnv(fetchImpl, fn) {
  const realFetch = globalThis.fetch;
  const keys = ["STRIPE_SECRET_KEY", "SUPABASE_SERVICE_ROLE_KEY", "AKUTE_API_KEY", "AKUTE_USER_ID", "RESEND_API_KEY"];
  const prev = Object.fromEntries(keys.map((k) => [k, process.env[k]]));
  process.env.STRIPE_SECRET_KEY = "sk_test_checkin";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.RESEND_API_KEY;
  process.env.AKUTE_API_KEY = "akute-test";
  process.env.AKUTE_USER_ID = "owner-test";
  globalThis.fetch = fetchImpl;
  try {
    await fn();
  } finally {
    globalThis.fetch = realFetch;
    for (const k of keys) {
      if (prev[k] === undefined) delete process.env[k]; else process.env[k] = prev[k];
    }
  }
}

function memberFetch(status, seen) {
  return async (url, init = {}) => {
    const u = String(url);
    seen.push({ url: u, method: init.method || "GET", body: init.body ? String(init.body) : "" });
    if (u.includes("/auth/v1/user")) return new Response(JSON.stringify(USER), { status: 200 });
    if (u.includes("/customers?")) return new Response(JSON.stringify({ data: [{ id: "cus_ck" }] }), { status: 200 });
    if (u.includes("/subscriptions?")) {
      return new Response(JSON.stringify({ data: [{ id: "sub_ck", status, customer: "cus_ck" }] }), { status: 200 });
    }
    if (u.includes("akutehealth.com") && u.includes("/patients")) {
      return new Response(JSON.stringify([{ id: "pat_ck", email: USER.email }]), { status: 200 });
    }
    if (u.includes("akutehealth.com") && u.includes("/tasks")) {
      return new Response(JSON.stringify({ id: "task_ck" }), { status: 200 });
    }
    return new Response("no", { status: 404 });
  };
}

const auth = (ip) => ({ authorization: "Bearer " + "y".repeat(40), "x-forwarded-for": ip });

test("check-in fields are validated against fixed lists", () => {
  assert.match(parseCheckin({ ...BASE, weight_lb: "40" }).error, /70 to 800/);
  assert.match(parseCheckin({ ...BASE, medication: "semaglutide-compounded" }).error, /Choose the GLP-1/);
  assert.match(parseCheckin({ ...BASE, missed: "" }).error, /missed doses/);
  const none = parseCheckin({ medication: "none", weight_lb: "", note: "" });
  assert.match(none.error, /weight or a short note/);
  const ok = parseCheckin({ ...BASE, side_effects: ["nausea", "made_up", "nausea"], warnings: ["not_real"] });
  assert.equal(ok.weight, 212.4);
  assert.deepEqual(ok.sideEffects, ["nausea"]);
  assert.deepEqual(ok.warnings, []);
  assert.equal(ok.urgent, false);
  assert.equal(parseCheckin({ medication: "none", weight_lb: "190" }).missed, "na");
  const switched = parseCheckin({ medication: "none", weight_lb: "190", dose: "5 mg weekly", missed: "two_plus" });
  assert.equal(switched.dose, "");
  assert.equal(switched.missed, "na");
  assert.doesNotMatch(checkinTaskText(switched), /dose as reported|Missed 2/);
  assert.match(parseCheckin({ ...BASE, missed: "na" }).error, /missed doses/);
});

test("check-in chart text lists what was reported and says it is not a visit", () => {
  const routine = checkinTaskText(parseCheckin(BASE));
  assert.match(routine, /Weight: 212\.4 lb \(patient-reported\)/);
  assert.match(routine, /GLP-1: Zepbound \(tirzepatide\), dose as reported: 5 mg weekly/);
  assert.match(routine, /Side effects: Nausea, Constipation/);
  assert.match(routine, /Warning signs: none of the 8 listed/);
  assert.match(routine, /does not count as one of the member's monthly visits/);
  const urgent = checkinTaskText(parseCheckin({ ...BASE, warnings: ["belly_back"] }));
  assert.match(urgent, /^Monthly check-in/);
  assert.match(urgent, new RegExp(`WARNING SIGNS REPORTED: ${CHECKIN_WARNINGS.belly_back}`));
});

test("an inactive member cannot send a check-in", async () => {
  const seen = [];
  await withEnv(memberFetch("canceled", seen), async () => {
    const r = await call({ method: "POST", headers: auth("198.51.100.31"), body: BASE });
    assert.equal(r.status, 402);
    assert.equal(r.body.code, "membership_inactive");
    assert.equal(seen.some((s) => s.url.includes("/tasks")), false);
  });
});

test("an active member's check-in files one task and is not recorded as a visit", async () => {
  const seen = [];
  await withEnv(memberFetch("active", seen), async () => {
    const r = await call({ method: "POST", headers: auth("198.51.100.32"), body: BASE });
    assert.equal(r.status, 200);
    assert.equal(r.body.urgent, false);
    const tasks = seen.filter((s) => s.url.includes("/tasks") && s.method === "POST");
    assert.equal(tasks.length, 1);
    const task = JSON.parse(tasks[0].body);
    assert.match(task.task, /^iSpry monthly check-in — weight and GLP-1$/);
    assert.equal(task.priority, "p2");
    assert.equal(seen.some((s) => s.url.includes("ispry_requests")), false);
  });
});

test("a warning sign marks the task urgent and tells the patient not to wait", async () => {
  const seen = [];
  await withEnv(memberFetch("active", seen), async () => {
    const r = await call({
      method: "POST",
      headers: auth("198.51.100.33"),
      body: { ...BASE, warnings: ["vomit_fluids", "mood"] },
    });
    assert.equal(r.status, 200);
    assert.equal(r.body.urgent, true);
    assert.equal(r.body.message, CHECKIN_URGENT_MESSAGE);
    assert.match(r.body.message, /911/);
    assert.match(r.body.message, /988/);
    const task = JSON.parse(seen.find((s) => s.url.includes("/tasks") && s.method === "POST").body);
    assert.match(task.task, /WARNING SIGNS$/);
    assert.equal(task.priority, "p1");
  });
});

test("a check-in needs Tennessee confirmation", async () => {
  const seen = [];
  await withEnv(memberFetch("active", seen), async () => {
    const r = await call({ method: "POST", headers: auth("198.51.100.34"), body: { ...BASE, in_tennessee: false } });
    assert.equal(r.status, 400);
    assert.match(r.body.error, /Tennessee/);
  });
});

test("GLP-1 pharmacy preference is charted only for weight-loss visits", () => {
  const weight = intakeChartSections({ summary: "Problem: Weight loss", pathway: "weight-loss", glp1Pharmacy: "maker" });
  assert.match(weight.contextPlain, /GLP-1 pharmacy preference: The drug maker's self-pay pharmacy/);
  assert.match(weight.contextPlain, /LillyDirect/);
  const missing = intakeChartSections({ summary: "Problem: Weight loss", pathway: "weight-loss" });
  assert.match(missing.contextPlain, /GLP-1 pharmacy preference: Not recorded\./);
  const uti = intakeChartSections({ summary: "Problem: UTI", pathway: "uti", glp1Pharmacy: "maker" });
  assert.doesNotMatch(uti.contextPlain, /GLP-1 pharmacy/);
  assert.deepEqual(Object.keys(GLP1_PHARMACY_CHOICES), ["local", "maker", "not_sure"]);
});

test("the weight-loss page explains maker pharmacies without quoting a price", async () => {
  const html = await readFile(new URL("../public/weight-loss-tennessee.html", import.meta.url), "utf8");
  assert.match(html, /id="glp1-pharmacy"/);
  assert.match(html, /lilly\.com\/lillydirect/);
  assert.match(html, /novocare\.com\/pharmacy/);
  const section = html.slice(html.indexOf('id="glp1-pharmacy"'), html.indexOf("Tell Spry if any of these apply"));
  assert.doesNotMatch(section, /\$\d/);
});

test("My care has a check-in form whose choices match the server lists", async () => {
  const html = await readFile(new URL("../public/member.html", import.meta.url), "utf8");
  assert.match(html, /id="mCheckinForm"/);
  for (const key of Object.keys(CHECKIN_WARNINGS)) assert.match(html, new RegExp(`name="warn" value="${key}"`));
  assert.match(html, /does not use one of your visits/);
});
