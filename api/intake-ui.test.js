import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";

const root = path.join(import.meta.dirname, "..");

async function loadIntake() {
  const src = await readFile(path.join(root, "public", "intake-ui.js"), "utf8");
  const sandbox = {};
  sandbox.globalThis = sandbox;
  vm.runInNewContext(src, sandbox, { filename: "intake-ui.js" });
  const ui = sandbox.IspryIntake;
  // Results are created in the vm realm. Copy them before deepEqual.
  return new Proxy(ui, {
    get(target, key) {
      const value = target[key];
      if (typeof value !== "function") return value;
      return (...args) => JSON.parse(JSON.stringify(value(...args)));
    },
  });
}

test("multi-select chips toggle, and None of these clears the rest", async () => {
  const ui = await loadIntake();
  assert.deepEqual(ui.toggleCheck([], "Fever", true), ["Fever"]);
  assert.deepEqual(ui.toggleCheck(["Fever"], "Cough", true), ["Fever", "Cough"]);
  assert.deepEqual(ui.toggleCheck(["Fever", "Cough"], "Fever", false), ["Cough"]);
  assert.deepEqual(ui.toggleCheck(["Fever", "Cough"], "None of these", true), ["None of these"]);
  assert.deepEqual(ui.toggleCheck(["None of these"], "Fever", true), ["Fever"]);
  assert.deepEqual(ui.toggleCheck(["None of these"], "None of these", false), []);
  assert.equal(ui.checkSendText(["Fever", "Cough"]), "Fever, Cough");
  assert.equal(ui.checkSendText(["None of these"]), "None of these");
  assert.equal(ui.checkSendText([]), "");

  const quick = ui.parseQuick("Any of these?\n[CHECK: Fever | Cough | Fever]");
  assert.equal(quick.multi, true);
  assert.deepEqual(quick.items, ["Fever", "Cough"]);
  const one = ui.parseQuick("How long?\n[OPTIONS: A day | A few days]");
  assert.equal(one.multi, false);
  assert.equal(ui.parseQuick("No chips here"), null);
});

test("chart prefill reads sex and pregnancy from the chat and ignores unrelated Not sure", async () => {
  const ui = await loadIntake();
  const filled = ui.chartPrefill([
    { role: "user", content: "Visit basics — Age: 34. Sex: Female (F). In Tennessee now: Yes.\n\nSore throat" },
    { role: "assistant", content: "How long has it hurt?\n[OPTIONS: A day | Not sure]" },
    { role: "user", content: "Not sure" },
    { role: "assistant", content: "Are you pregnant or breastfeeding?\n[CHECK: Pregnant | Breastfeeding]" },
    { role: "user", content: "Not pregnant or breastfeeding" },
  ]);
  assert.deepEqual(filled, { sex: "female", pregnancy: "not_pregnant" });

  assert.equal(ui.chartPrefill([
    { role: "user", content: "Visit basics — Age: 40. Sex: Male (M). In Tennessee now: Yes.\n\nCough" },
    { role: "user", content: "I am pregnant" },
  ]).pregnancy, "pregnant");

  assert.equal(ui.chartPrefill([
    { role: "assistant", content: "Pregnancy or breastfeeding?" },
    { role: "user", content: "Pregnant and breastfeeding" },
  ]).pregnancy, "both");

  assert.equal(ui.chartPrefill([
    { role: "assistant", content: "Any chance of pregnancy or breastfeeding?" },
    { role: "user", content: "Not sure" },
  ]).pregnancy, "not_sure");

  assert.equal(ui.chartPrefill([
    { role: "assistant", content: "Are you pregnant or breastfeeding?" },
    { role: "user", content: "Not pregnant, but breastfeeding" },
  ]).pregnancy, "breastfeeding");

  assert.equal(ui.chartPrefill([
    { role: "user", content: "Not sure if I'm pregnant or breastfeeding" },
  ]).pregnancy, "");
  assert.equal(ui.chartPrefill([
    { role: "assistant", content: "Are you pregnant or breastfeeding?" },
    { role: "user", content: "I'm not breastfeeding" },
  ]).pregnancy, "");
  assert.equal(ui.chartPrefill([
    { role: "user", content: "No longer breastfeeding" },
  ]).pregnancy, "");

  const synopsis = ui.synopsisFromMessages([
    { role: "assistant", content: "[SYNOPSIS]\nMost likely: a viral sore throat." },
    { role: "assistant", content: "[READY]\nProblem: sore throat" },
  ]);
  assert.match(synopsis, /viral sore throat/);
  assert.doesNotMatch(synopsis, /\[SYNOPSIS\]|\[READY\]/);

  assert.equal(ui.chartPrefill([
    { role: "user", content: "My pregnancy test was negative and I have a sore throat." },
  ]).pregnancy, "");

  assert.deepEqual(ui.pregnancyFieldState("female"), { show: true, required: true });
  assert.deepEqual(ui.pregnancyFieldState("other"), { show: true, required: true });
  assert.deepEqual(ui.pregnancyFieldState("male"), { show: false, required: false });
  assert.match(ui.inlineFieldMessage("pregnancy"), /pregnancy and breastfeeding/i);
  assert.equal(ui.callbackPhoneError(""), "");
  assert.equal(ui.callbackPhoneError("(731) 555-0100"), "");
  assert.equal(ui.callbackPhoneError("7315550100"), "");
  assert.match(ui.callbackPhoneError("555"), /10-digit/);
  assert.match(ui.inlineFieldMessage("consent"), /Telehealth/i);
});

test("voice defaults off and the saved chat has no identifiers", async () => {
  const ui = await loadIntake();
  assert.equal(ui.voiceEnabled(null), false);
  assert.equal(ui.voiceEnabled(""), false);
  assert.equal(ui.voiceEnabled("0"), false);
  assert.equal(ui.voiceEnabled("1"), true);

  const snap = ui.chatSnapshot({
    intakeSent: true,
    locked: false,
    messages: [
      { role: "user", content: "Sore throat. Email ada@example.com. Call 731-555-0100. My name is Ada Lovelace. DOB 1990-04-01. 12 Main St." },
      { role: "assistant", content: "How long?\n[OPTIONS: A day | A few days]" },
    ],
  });
  const raw = JSON.stringify(snap);
  assert.deepEqual(Object.keys(snap).sort(), ["intakeSent", "locked", "messages", "v"]);
  assert.equal(snap.messages.length, 2);
  assert.doesNotMatch(raw, /ada@example.com|731-555-0100|1990-04-01|12 Main St|Ada Lovelace/i);
  assert.match(raw, /Sore throat/);
  const restored = ui.parseChatSnapshot(raw);
  assert.equal(restored.intakeSent, true);
  assert.equal(restored.messages[1].role, "assistant");
  assert.equal(ui.parseChatSnapshot("{"), null);
  assert.equal(ui.parseChatSnapshot(JSON.stringify({ v: 1, messages: [] })), null);
});

test("the page wires chips, voice, pregnancy, and chat restore to those helpers", async () => {
  const home = await readFile(path.join(root, "public", "home.js"), "utf8");
  const html = await readFile(path.join(root, "public", "index.html"), "utf8");
  assert.match(home, /IspryIntake\.renderQuick/);
  assert.match(home, /IspryIntake\.voiceEnabled/);
  assert.match(home, /IspryIntake\.chartPrefill/);
  assert.match(home, /IspryIntake\.chatSnapshot/);
  assert.match(home, /ispry_chat_v1/);
  assert.match(home, /synopsisFromMessages/);
  assert.match(home, /function discardChat/);
  const account = await readFile(path.join(root, "public", "account.js"), "utf8");
  assert.match(account, /sessionStorage\.removeItem\("ispry_chat_v1"\)/);
  assert.match(home, /preg-live/);
  assert.match(home, /scrollIntoView/);
  assert.match(home, /inlineFieldMessage/);
  assert.doesNotMatch(home, /ask\("None of these"\)/);
  assert.match(home, /var payload = \{ messages: messagesForApi\(\) \}/);
  const sexAt = home.indexOf('name="sex"');
  const pregAt = home.indexOf('name="pregnancy"');
  const allergyAt = home.indexOf('name="allergies"');
  assert.ok(sexAt > 0 && sexAt < pregAt && pregAt < allergyAt);
  assert.match(html, /id="speaker"[^>]*aria-pressed="false"/);
  assert.match(html, /Spry voice is off/);
  assert.match(html, /intake-ui\.js/);
  assert.doesNotMatch(html, /HIPAA-compliant/);
});
