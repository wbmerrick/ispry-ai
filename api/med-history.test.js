import test from "node:test";
import assert from "node:assert/strict";
import {
  MED_HISTORY_UNAVAILABLE,
  fitTaskDescription,
  formatMedicationLine,
  loadMedicationHistory,
  medHistoryEnabled,
  medicationSection,
  medicationsFromPayload,
  selfReportedMedications,
} from "./_lib/med-history.js";
import { redFlagChartLine, screenRedFlags } from "./_lib/red-flags.js";
import { spryTaskMetaLine } from "./spry.js";
import { healthBody } from "./health.js";
import handoff from "./handoff.js";

const CHART = [
  { name: "lisinopril", strength: "10 mg", directions: "1 tablet daily", status: "active" },
];
const EXTERNAL = {
  medications: [
    { display_name: "atorvastatin 20 mg", sig: "1 tablet nightly", status: "filled" },
  ],
};
const SUMMARY = [
  "Most likely: sore throat",
  "Medications: lisinopril 10 mg",
  "- metformin 500 mg",
  "Problem: Sore throat",
  "History of gallbladder disease.",
].join("\n");

function jsonResponse(body, status = 200) {
  return new Response(typeof body === "string" ? body : JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

test("a successful Akute read lists chart meds, cached external history, and the synopsis", async () => {
  const urls = [];
  const med = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: SUMMARY,
    env: { AKUTE_MED_HISTORY: "1", AKUTE_API_KEY: "test-key", AKUTE_BASE_URL: "https://api.akutehealth.com/v1" },
    timeoutMs: 1000,
    fetchImpl: async (url, init) => {
      urls.push(String(url));
      assert.equal(init.headers["X-API-Key"], "test-key");
      assert.equal(init.method, "GET");
      if (String(url).includes("/medications/history/cached")) return jsonResponse(EXTERNAL);
      if (String(url).includes("/medications/history")) throw new Error("live history must not be called");
      if (String(url).includes("/medications?")) return jsonResponse(CHART);
      throw new Error(`unexpected ${url}`);
    },
  });
  assert.equal(urls.length, 2);
  assert.ok(urls.some((u) => u.includes("/medications?") && u.includes("patient_id=pt_abc123")));
  assert.ok(urls.some((u) => u.includes("/medications/history/cached?")));
  assert.equal(urls.some((u) => /\/medications\/history\?/.test(u)), false);
  assert.match(med.plain, /Chart medications \(Akute\):/);
  assert.match(med.plain, /lisinopril 10 mg — 1 tablet daily — active/);
  assert.match(med.plain, /External medication history \(Surescripts, cached in Akute\):/);
  assert.match(med.plain, /atorvastatin 20 mg — 1 tablet nightly — filled/);
  assert.match(med.plain, /Patient-reported medications \(intake synopsis\):/);
  assert.match(med.plain, /lisinopril 10 mg; metformin 500 mg/);
  assert.doesNotMatch(med.plain, /gallbladder/);
  assert.match(med.html, /atorvastatin 20 mg/);
  assert.doesNotMatch(med.html, /<script/);
  const chartAt = med.plain.indexOf("Chart medications");
  const externalAt = med.plain.indexOf("External medication history");
  const selfAt = med.plain.indexOf("Patient-reported medications");
  assert.ok(chartAt < externalAt && externalAt < selfAt);
});

test("an empty medication list says none on file and is not the failure note", async () => {
  const med = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: "Problem: Sore throat",
    env: { AKUTE_MED_HISTORY: "1", AKUTE_API_KEY: "test-key" },
    fetchImpl: async (url) => {
      if (String(url).includes("/history/cached")) return jsonResponse({ medications: [] });
      return jsonResponse([]);
    },
  });
  assert.match(med.plain, /Chart medications \(Akute\):\n- None on file\./);
  assert.match(med.plain, /External medication history \(Surescripts, cached in Akute\):\n- None on file\./);
  assert.doesNotMatch(med.plain, /Patient-reported medications/);
  assert.doesNotMatch(med.plain, new RegExp(MED_HISTORY_UNAVAILABLE));
  assert.equal(med.chartError, false);
  assert.equal(med.externalError, false);
});

test("an Akute error or a timeout still returns the failure note and no response body", async () => {
  const denied = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: "Medications: lisinopril 10 mg",
    env: { AKUTE_MED_HISTORY: "1", AKUTE_API_KEY: "test-key" },
    fetchImpl: async () => jsonResponse("secret-drug-from-error semaglutide", 403),
  });
  assert.match(denied.plain, new RegExp(`Medication history\\n${MED_HISTORY_UNAVAILABLE}`));
  assert.match(denied.plain, /Patient-reported medications \(intake synopsis\):\n- lisinopril 10 mg/);
  assert.doesNotMatch(denied.plain, /secret-drug-from-error|semaglutide/);
  assert.equal(denied.chartError, true);
  assert.equal(denied.externalError, true);

  const started = Date.now();
  const hung = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: "",
    env: { AKUTE_MED_HISTORY: "1", AKUTE_API_KEY: "test-key" },
    timeoutMs: 500,
    fetchImpl: (_url, init) => new Promise((_resolve, reject) => {
      const timer = setTimeout(() => reject(new Error("should have timed out")), 5000);
      init.signal.addEventListener("abort", () => {
        clearTimeout(timer);
        const err = new Error("aborted");
        err.name = "AbortError";
        reject(err);
      });
    }),
  });
  assert.ok(Date.now() - started < 1500);
  assert.equal(hung.plain, `Medication history\n${MED_HISTORY_UNAVAILABLE}`);
  assert.equal(hung.externalError, true);
});

test("the flag defaults off and does not call Akute", async () => {
  for (const value of [undefined, "", "0", "true", "yes"]) {
    assert.equal(medHistoryEnabled({ AKUTE_MED_HISTORY: value }), false);
  }
  assert.equal(medHistoryEnabled({ AKUTE_MED_HISTORY: " 1 " }), true);
  let called = false;
  const med = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: SUMMARY,
    env: { AKUTE_API_KEY: "test-key" },
    fetchImpl: async () => { called = true; return jsonResponse(CHART); },
  });
  assert.equal(called, false);
  assert.equal(med.enabled, false);
  assert.equal(med.plain, "");
  assert.equal(med.html, "");
});

test("the medication block keeps the red-flag rule line and the model line intact", () => {
  const screen = screenRedFlags("History of gallbladder disease.");
  const flagLine = redFlagChartLine(screen);
  const metaLine = spryTaskMetaLine("anthropic/claude-sonnet-4.6");
  assert.match(flagLine, /glp1-gallbladder \[advisory\]/);
  assert.match(metaLine, /prompt spry-intake-/);
  const core = [
    "Spry AI intake — synopsis / differential for physician review (patient-reported, not verified)",
    flagLine,
    "- Most likely: sore throat",
    metaLine,
  ].join("\n");
  const section = medicationSection({
    chart: CHART,
    external: medicationsFromPayload(EXTERNAL),
    selfReported: selfReportedMedications(SUMMARY),
  });
  const task = `${core}\n\n${section.plain}`;
  assert.ok(task.includes(flagLine));
  assert.ok(task.includes(metaLine));
  assert.ok(task.indexOf(flagLine) < task.indexOf(metaLine));
  assert.ok(task.indexOf(metaLine) < task.indexOf("Medication history"));
  assert.equal(fitTaskDescription(task, 2000), task);

  const long = `${core}\n${"- detail\n".repeat(400)}\n${metaLine}\n\n${section.plain}`;
  const fitted = fitTaskDescription(long, 2000);
  assert.ok(fitted.length <= 2000);
  assert.ok(fitted.includes(flagLine));
  assert.ok(fitted.includes(metaLine));
  assert.ok(fitted.includes("lisinopril 10 mg"));
  assert.equal(fitted.indexOf(flagLine), fitted.indexOf("Deterministic red-flag screen"));
  assert.equal((fitted.match(/Spry metadata \(non-clinical\):/g) || []).length, 1);
  assert.equal((fitted.match(/Deterministic red-flag screen/g) || []).length, 1);
});

test("medication text is escaped and a strength already in the name is not repeated", () => {
  assert.equal(
    formatMedicationLine({ name: "metformin 500 mg", strength: "500 mg", directions: "Take 1 & rest" }),
    "metformin 500 mg — Take 1 & rest",
  );
  assert.equal(formatMedicationLine({ name: "drug <script>alert</script>" }), "drug alert");
  const section = medicationSection({
    chart: [{ name: 'lisinopril & "metformin"', directions: "daily" }],
    external: [],
  });
  assert.match(section.html, /lisinopril &amp; &quot;metformin&quot;/);
  assert.doesNotMatch(section.html, /<script/);
  assert.equal(selfReportedMedications("Medications: none").text, "None reported.");
  assert.equal(selfReportedMedications("Most likely: viral illness").present, false);
});

test("a chart hit with a failed external read keeps the chart list and the failure note", async () => {
  const med = await loadMedicationHistory({
    patientId: "pt_abc123",
    summary: "",
    env: { AKUTE_MED_HISTORY: "1", AKUTE_API_KEY: "k" },
    fetchImpl: async (url) => {
      if (String(url).includes("/history/cached")) return jsonResponse({ message: "not permitted" }, 403);
      return jsonResponse(CHART);
    },
  });
  assert.match(med.plain, /lisinopril 10 mg/);
  assert.match(med.plain, new RegExp(MED_HISTORY_UNAVAILABLE));
  assert.equal(med.chartError, false);
  assert.equal(med.externalError, true);
  assert.doesNotMatch(med.plain, /not permitted/);
});

function mockRes() {
  return {
    statusCode: 0,
    headers: {},
    body: "",
    setHeader(k, v) { this.headers[k] = v; },
    end(s) { this.body = s || ""; },
  };
}

test("handoff puts medication history on the Akute task and not in the physician email", async () => {
  const prev = {
    AKUTE_API_KEY: process.env.AKUTE_API_KEY,
    AKUTE_USER_ID: process.env.AKUTE_USER_ID,
    AKUTE_BASE_URL: process.env.AKUTE_BASE_URL,
    AKUTE_MED_HISTORY: process.env.AKUTE_MED_HISTORY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    RESEND_API_KEY: process.env.RESEND_API_KEY,
    NOTIFY_TO: process.env.NOTIFY_TO,
    NOTIFY_FROM: process.env.NOTIFY_FROM,
  };
  process.env.AKUTE_API_KEY = "akute-test";
  process.env.AKUTE_USER_ID = "physician-user";
  process.env.AKUTE_BASE_URL = "https://api.akutehealth.com/v1";
  process.env.AKUTE_MED_HISTORY = "1";
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  process.env.RESEND_API_KEY = "re_test";
  process.env.NOTIFY_TO = "office@example.com";
  process.env.NOTIFY_FROM = "iSpry <notify@example.com>";
  const realFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET", body: init.body || "" });
    if (u.includes("/auth/v1/user")) {
      return jsonResponse({
        id: "11111111-1111-4111-8111-111111111111",
        email: "ada@example.com",
        email_confirmed_at: "2026-01-01T00:00:00Z",
      });
    }
    if (u.includes("supabase.co")) throw new Error(`supabase must not be called: ${u}`);
    if (u.includes("/patients?")) {
      return jsonResponse([{
        id: "pt_abc123",
        email: "ada@example.com",
        first_name: "Ada",
        last_name: "Lovelace",
        date_of_birth: "1990-01-02",
      }]);
    }
    if (u.includes("/appointments")) return jsonResponse([]);
    if (u.includes("/medications/history/cached")) return jsonResponse(EXTERNAL);
    if (/\/medications\/history(\?|$)/.test(u)) throw new Error("live history must not be called");
    if (u.includes("/medications?")) return jsonResponse(CHART);
    if (u.includes("/tasks")) return jsonResponse({ id: "task_abc123" });
    if (u.includes("api.resend.com")) return jsonResponse({ id: "em_1" });
    throw new Error(`unexpected ${u}`);
  };
  try {
    const summary = [
      "Most likely: sore throat",
      "Medications: lisinopril 10 mg daily",
      "Problem: Sore throat",
      "History of gallbladder disease.",
    ].join("\n");
    const res = mockRes();
    await handoff({
      method: "POST",
      url: "/api/handoff",
      headers: {
        origin: "http://localhost:3000",
        authorization: `Bearer ${"a".repeat(40)}`,
        "x-forwarded-for": "203.0.113.45",
      },
      body: {
        first_name: "Ada",
        last_name: "Lovelace",
        date_of_birth: "1990-01-02",
        sex: "female",
        email: "ada@example.com",
        phone: "7315550100",
        allergies: "No known drug allergies",
        medications: "None",
        pregnancy: "not_pregnant",
        callback_window: "afternoon",
        summary,
        in_tennessee: true,
        consent: true,
        after: "pay",
        plan: "membership",
        spry_model: "anthropic/claude-sonnet-4.6",
      },
    }, res);
    assert.equal(res.statusCode, 200, res.body);
    const task = calls.find((call) => call.url.includes("/tasks") && call.method === "POST");
    assert.ok(task);
    const description = JSON.parse(task.body).description;
    const flagLine = redFlagChartLine(screenRedFlags(summary));
    const metaLine = spryTaskMetaLine("anthropic/claude-sonnet-4.6");
    assert.match(flagLine, /glp1-gallbladder \[advisory\]/);
    assert.ok(description.includes(flagLine));
    assert.ok(description.includes(metaLine));
    assert.ok(description.indexOf(flagLine) < description.indexOf(metaLine));
    assert.ok(description.indexOf(metaLine) < description.indexOf("Medication history"));
    assert.match(description, /lisinopril 10 mg — 1 tablet daily — active/);
    assert.match(description, /atorvastatin 20 mg/);
    assert.match(description, /Patient-reported medications \(intake synopsis\):/);
    assert.match(description, /lisinopril 10 mg daily/);
    const mail = calls.find((call) => call.url.includes("api.resend.com"));
    assert.ok(mail);
    assert.doesNotMatch(mail.body, /lisinopril|atorvastatin|gallbladder|Medication history|glp1-gallbladder/i);
    assert.match(mail.body, /flagged/);
    assert.equal(calls.some((call) => call.url.includes("/rest/v1/")), false);
    assert.ok(calls.some((call) => call.url.includes("/auth/v1/user")));
    for (const call of calls) {
      if (call.url.includes("/tasks")) continue;
      assert.doesNotMatch(String(call.body), /lisinopril|atorvastatin/i, call.url);
    }
    assert.equal(calls.some((call) => /\/medications\/history(\?|$)/.test(call.url)), false);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of Object.entries(prev)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("health reports the medication-history flag as a boolean and not a drug name", () => {
  const prev = process.env.AKUTE_MED_HISTORY;
  try {
    delete process.env.AKUTE_MED_HISTORY;
    assert.equal(healthBody().akute_med_history, false);
    process.env.AKUTE_MED_HISTORY = "1";
    const body = healthBody();
    assert.equal(body.akute_med_history, true);
    assert.equal(typeof body.akute_med_history, "boolean");
    assert.doesNotMatch(JSON.stringify(body), /lisinopril|semaglutide/);
  } finally {
    if (prev === undefined) delete process.env.AKUTE_MED_HISTORY;
    else process.env.AKUTE_MED_HISTORY = prev;
  }
});
