import test from "node:test";
import assert from "node:assert/strict";
import { handleOps } from "./ops.js";
import { candidateOf, findLabCodes, panelsJson, safePerformerId } from "./_lib/lab-codes.js";

const KEY = "akute_test_key_value";
const PERFORMER = "f-e20f61500ba128d340068ff6";

function catalog(byTerm = {}, { status = 200 } = {}) {
  const calls = [];
  const fetchImpl = async (url, init = {}) => {
    calls.push({ url, method: init.method, key: init.headers?.["X-API-Key"] });
    if (status !== 200) return { ok: false, status, json: async () => ({}) };
    const term = new URL(url).searchParams.get("query");
    return { ok: true, status: 200, json: async () => ({ data: byTerm[term] || [] }) };
  };
  return { calls, fetchImpl };
}

const CMP = { system: "urn:uuid:f:e90f6150fc112badf159be4f", code: "19115", display: "COMPREHENSIVE METABOLIC PANEL" };

test("searches each panel at the chosen lab with GET only, and pre-builds codes", async () => {
  const { calls, fetchImpl } = catalog({
    "comprehensive metabolic": [CMP, CMP],
    lipid: [{ system: "urn:uuid:f:abc", code: "303756", display: "LIPID PANEL" }],
    "hemoglobin a1c": [{ coding: [{ system: "urn:uuid:f:abc", code: "001453", display: "HEMOGLOBIN A1C" }] }],
  });
  const out = await findLabCodes({ env: { AKUTE_API_KEY: KEY }, fetchImpl, performer: PERFORMER });
  assert.equal(out.performer_id, PERFORMER);
  assert.equal(out.performer_source, "entered");
  assert.equal(out.environment, "production");
  const byId = Object.fromEntries(out.panels.map((p) => [p.id, p]));
  assert.equal(byId.cmp.status, "found");
  assert.equal(byId.cmp.candidates.length, 1, "duplicates removed");
  assert.equal(byId.lipid.term, "lipid", "falls back to the second search term");
  assert.equal(byId.a1c.candidates[0].code, "001453");
  assert.equal(byId.tsh.status, "not_found");
  for (const c of calls) {
    assert.equal(c.method, "GET");
    assert.equal(c.key, KEY);
    assert.match(c.url, /^https:\/\/api\.akutehealth\.com\/v1\/procedures\?/);
    assert.equal(new URL(c.url).searchParams.get("performer_organization_id"), PERFORMER);
  }
  assert.doesNotMatch(JSON.stringify(out), new RegExp(KEY));
});

test("uses AKUTE_LAB_PERFORMER_ID when no performer is entered, and staging when configured", async () => {
  const { calls, fetchImpl } = catalog({ cbc: [{ system: "urn:uuid:f:x", code: "005009", display: "CBC WITH DIFFERENTIAL" }] });
  const out = await findLabCodes({
    env: { AKUTE_API_KEY: KEY, AKUTE_LAB_PERFORMER_ID: PERFORMER, AKUTE_BASE_URL: "https://api.staging.akutehealth.com/v1/" },
    fetchImpl,
  });
  assert.equal(out.performer_source, "env");
  assert.equal(out.environment, "staging");
  assert.ok(calls.every((c) => c.url.startsWith("https://api.staging.akutehealth.com/v1/procedures?")));
});

test("missing key, missing or bad performer make no Akute call", async () => {
  let called = 0;
  const fetchImpl = async () => { called += 1; return { ok: true, status: 200, json: async () => ({}) }; };
  assert.equal((await findLabCodes({ env: {}, fetchImpl, performer: PERFORMER })).error, "akute_key_missing");
  assert.equal((await findLabCodes({ env: { AKUTE_API_KEY: KEY }, fetchImpl })).error, "performer_missing");
  const bad = await findLabCodes({ env: { AKUTE_API_KEY: KEY, AKUTE_LAB_PERFORMER_ID: PERFORMER }, fetchImpl, performer: "f-1&x=y" });
  assert.equal(bad.error, "performer_invalid", "a bad entry never silently falls back to the saved lab");
  assert.equal(called, 0);
  assert.equal(safePerformerId("../x"), "");
});

test("a rejected key is reported once per panel and stops searching", async () => {
  const { calls, fetchImpl } = catalog({}, { status: 401 });
  const out = await findLabCodes({ env: { AKUTE_API_KEY: KEY }, fetchImpl, performer: PERFORMER });
  assert.equal(out.error, "akute_key_rejected");
  assert.equal(calls.length, 5);
});

test("entries that would be refused at order time are dropped; JSON matches AKUTE_LAB_PANELS", () => {
  assert.equal(candidateOf({ system: "http://x", code: "1", display: "X" }), null);
  assert.equal(candidateOf({ system: "urn:uuid:f:x", code: "1", display: "<script>" }), null);
  const json = JSON.parse(panelsJson({ cmp: CMP, lipid: { system: "bad" }, nope: CMP }));
  assert.deepEqual(Object.keys(json), ["cmp"]);
  assert.deepEqual(json.cmp, [CMP]);
});

function callOps(deps, url) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      setHeader() {},
      end(body) { resolve({ status: this.statusCode, body: JSON.parse(body) }); },
    };
    handleOps({ url, method: "GET", headers: { origin: "https://ispry.ai", authorization: `Bearer ${"b".repeat(30)}` } }, res, deps);
  });
}

test("/api/ops?check=lab_codes is physician-only and passes the performer through", async () => {
  const seen = [];
  const labCodes = async (opts) => { seen.push(opts.performer); return { panels: [] }; };
  const patient = await callOps({
    sessionUser: async () => ({ id: "33333333-3333-4333-8333-333333333333", email: "p@example.com", email_confirmed_at: "2026-01-01" }),
    env: { PHYSICIAN_EMAILS: "doc@example.com" },
    labCodes,
  }, `/api/ops?check=lab_codes&performer=${PERFORMER}`);
  assert.equal(patient.status, 403);
  assert.equal(seen.length, 0);

  const doc = await callOps({
    sessionUser: async () => ({ id: "44444444-4444-4444-8444-444444444444", email: "doc@example.com", email_confirmed_at: "2026-01-01" }),
    env: { PHYSICIAN_EMAILS: "doc@example.com" },
    labCodes,
    load: async () => { throw new Error("metrics should not load"); },
  }, `/api/ops?check=lab_codes&performer=${PERFORMER}`);
  assert.equal(doc.status, 200);
  assert.deepEqual(seen, [PERFORMER]);
});
