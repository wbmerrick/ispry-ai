// Browser helpers for the Spry intake. No network, no account identifiers.
// Loaded as a classic script before home.js. Tests run this file as-is.
(function (root) {
  "use strict";

  var REMOVED = "[removed]";

  function redactForStorage(text) {
    var s = String(text == null ? "" : text);
    s = s.replace(
      /^([^\n]*\b(?:pharmac(?:y|ies)|street address|mailing address|home address|address|date of birth|birthdate|birth date|dob|phone|mobile|cell|callback(?:\s+phone|\s+number)?|e-?mail|full name|first name|last name|patient name)\b[^\n:=]{0,40}[:=]\s*)(\S[^\n]*)$/gim,
      "$1" + REMOVED
    );
    s = s.replace(/\bmy name is\s+\S+(?:\s+\S+){0,2}/gi, "my name is " + REMOVED);
    s = s.replace(/\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/gi, REMOVED);
    s = s.replace(/\b\d{3}-\d{2}-\d{4}\b/g, REMOVED);
    s = s.replace(/\b\d{4}-\d{2}-\d{2}\b/g, REMOVED);
    s = s.replace(/\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/g, REMOVED);
    s = s.replace(/\b(?:\+?1[\s.-]*)?(?:\(\s*\d{3}\s*\)|\d{3})[\s.-]*\d{3}[\s.-]*\d{4}\b/g, REMOVED);
    s = s.replace(/\b\d{10,11}\b/g, REMOVED);
    s = s.replace(
      /\b\d{1,6}\s+(?:[A-Za-z0-9.'-]+\s+){0,4}(?:street|st|avenue|ave|road|rd|boulevard|blvd|drive|dr|lane|ln|way|court|ct|highway|hwy)\b\.?/gi,
      REMOVED
    );
    return s;
  }

  var OPT_RE = /\s*\[(OPTIONS|CHECK)\s*:\s*([^\]]*)\]\s*/gi;

  function parseQuick(text) {
    var m, last = null, re = new RegExp(OPT_RE.source, "gi");
    while ((m = re.exec(String(text || "")))) last = m;
    if (!last) return null;
    var seen = {}, items = [];
    last[2].split("|").forEach(function (s) {
      s = s.replace(/[*_`<>]/g, "").trim().slice(0, 60);
      var k = s.toLowerCase();
      if (s && !seen[k] && items.length < 8) { seen[k] = 1; items.push(s); }
    });
    if (!items.length) return null;
    return { multi: last[1].toUpperCase() === "CHECK" && items.length > 1, items: items };
  }

  function isNone(label) {
    return String(label || "").trim().toLowerCase() === "none of these";
  }

  /** Toggle a multi-select chip. "None of these" clears every other choice. */
  function toggleCheck(picks, label, on) {
    var current = Array.isArray(picks) ? picks.slice() : [];
    if (isNone(label)) return on ? ["None of these"] : [];
    current = current.filter(function (x) { return !isNone(x); });
    if (on) {
      if (current.indexOf(label) === -1) current.push(label);
    } else {
      current = current.filter(function (x) { return x !== label; });
    }
    return current;
  }

  function checkSendText(picks) {
    if (!picks || !picks.length) return "";
    if (picks.length === 1 && isNone(picks[0])) return "None of these";
    return picks.filter(function (x) { return !isNone(x); }).join(", ");
  }

  function mapPregnancy(text) {
    var s = String(text || "").replace(/\s+/g, " ").trim();
    if (!s) return "";
    // A mixed or uncertain sentence is not a chart fact. Leave the field blank
    // so the patient answers it, instead of filing the wrong status.
    var exactUnsure = /^(?:not sure|unsure|i(?:'m| am) not sure)[.!]?$/i.test(s);
    var unsure = /\b(?:not sure|unsure|uncertain|don'?t know|do not know)\b/i.test(s);
    if (exactUnsure) return "not_sure";
    if (unsure) return "";

    var deniesPreg = /\b(?:not|no longer|isn'?t|aren'?t)\s+pregnant\b/i.test(s);
    var deniesFeed = /\b(?:not|no|no longer|isn'?t|aren'?t)\s+(?:breast[\s-]?feeding|breastfeeding|nursing)\b/i.test(s)
      || /\bor\s+(?:breast[\s-]?feeding|breastfeeding|nursing)\b/i.test(s);
    if (/\bneither\b/i.test(s) || /not pregnant or breastfeeding/i.test(s) || (deniesPreg && deniesFeed)) {
      return "not_pregnant";
    }
    var affirmsFeed = /\b(?:breast[\s-]?feeding|breastfeeding|nursing)\b/i.test(s) && !deniesFeed;
    var affirmsPreg = /\bpregnant\b/i.test(s) && !deniesPreg;
    if (affirmsPreg && affirmsFeed && !deniesPreg && !deniesFeed) return "both";
    // "Not pregnant, but breastfeeding" is breastfeeding, not "neither".
    if (deniesPreg && affirmsFeed && !deniesFeed) return "breastfeeding";
    if (deniesPreg) return "not_pregnant";
    if (affirmsFeed && !affirmsPreg) return "breastfeeding";
    if (affirmsPreg) return "pregnant";
    return "";
  }

  function mentionsPregnancy(text) {
    return /pregnan|breastfeed|breast[\s-]?feeding|\bnursing\b/i.test(String(text || ""));
  }

  /**
   * Sex at birth and pregnancy from chat text already on the page.
   * Later answers win. "Not sure" counts only after a pregnancy question.
   */
  function chartPrefill(messages) {
    var sex = "";
    var pregnancy = "";
    var asked = false;
    (Array.isArray(messages) ? messages : []).forEach(function (m) {
      var text = String(m && m.content || "");
      if (!m || m.role === "assistant") {
        asked = mentionsPregnancy(text);
        return;
      }
      var basics = text.match(/\bSex:\s*(Female|Male|Other)\b/i);
      if (basics) {
        var word = basics[1].toLowerCase();
        sex = word === "female" ? "female" : word === "male" ? "male" : "other";
      }
      var sexLine = text.match(/\bsex at birth\b[^.\n]{0,40}\b(female|male|other)\b/i);
      if (sexLine) sex = sexLine[1].toLowerCase();
      if (mentionsPregnancy(text) || asked) {
        var mapped = mapPregnancy(text);
        if (mapped === "not_sure" && !asked && !mentionsPregnancy(text)) mapped = "";
        if (mapped) pregnancy = mapped;
      }
      asked = false;
    });
    return { sex: sex, pregnancy: pregnancy };
  }

  /** Last Spry synopsis in the thread, so a reload can still file it to the chart. */
  function synopsisFromMessages(messages) {
    var found = "";
    (Array.isArray(messages) ? messages : []).forEach(function (m) {
      if (!m || m.role !== "assistant") return;
      var text = String(m.content || "");
      if (/\[(?:READY|MEMBER|EMERGENCY)\]/i.test(text)) return;
      var synopsis = /\[SYNOPSIS\]/i.test(text);
      var likely = /^\s*(?:[-*•]\s*|\d+[.)]\s*)?(?:\*\*|__)?Most likely\b/mi.test(text);
      if (!synopsis && !likely) return;
      var cleaned = text.replace(/\s*\[(?:SYNOPSIS|READY|MEMBER|EMERGENCY)\]\s*/gi, "\n").replace(/\s*\[(?:OPTIONS|CHECK)\b[^\]]*\]?\s*/gi, "\n").trim();
      if (cleaned) found = cleaned;
    });
    return found;
  }

  function pregnancyFieldState(sex) {
    var show = sex === "female" || sex === "other";
    return { show: show, required: show };
  }

  function callbackPhoneError(value) {
    var raw = String(value || "").trim();
    if (!raw) return "";
    var digits = raw.replace(/\D/g, "");
    if (digits.length === 10 || (digits.length === 11 && digits.charAt(0) === "1")) return "";
    return "Enter a 10-digit callback phone number.";
  }

  function inlineFieldMessage(name) {
    switch (String(name || "")) {
      case "pregnancy":
        return "Please answer pregnancy and breastfeeding.";
      case "sex":
        return "Please choose sex at birth.";
      case "first_name":
        return "Please enter your first name.";
      case "last_name":
        return "Please enter your last name.";
      case "date_of_birth":
        return "Please enter your date of birth.";
      case "email":
        return "Enter a valid email address.";
      case "phone":
        return "Enter a callback phone number.";
      case "allergies":
        return "Please list drug allergies, or say you have none.";
      case "medications":
        return "Please list medicines, or say none.";
      case "callback_window":
        return "Please choose the best time for a callback.";
      case "pharmacy_name":
        return "Please enter the pharmacy name.";
      case "pharmacy_city":
        return "Please enter the pharmacy city or address.";
      case "pharmacy_phone":
        return "Please enter the pharmacy phone.";
      case "glp1_pharmacy":
        return "Please choose where a GLP-1 should go if one is prescribed.";
      case "in_tennessee":
        return "Please confirm you will be in Tennessee during the visit.";
      case "consent":
        return "Please agree to the Telehealth informed consent.";
      default:
        return "Please complete this field.";
    }
  }

  /** Spoken replies stay off until the patient chooses "1". Missing is off. */
  function voiceEnabled(stored) {
    return stored === "1";
  }

  function chatSnapshot(state) {
    state = state || {};
    var messages = [];
    (Array.isArray(state.messages) ? state.messages : []).slice(-48).forEach(function (m) {
      if (!m) return;
      var role = m.role === "assistant" ? "assistant" : "user";
      var content = redactForStorage(m.content).slice(0, 3500);
      if (!content) return;
      messages.push({ role: role, content: content });
    });
    return { v: 1, intakeSent: !!state.intakeSent, locked: !!state.locked, messages: messages };
  }

  function parseChatSnapshot(raw) {
    var data;
    try { data = typeof raw === "string" ? JSON.parse(raw) : raw; } catch (e) { return null; }
    if (!data || data.v !== 1 || !Array.isArray(data.messages)) return null;
    var snap = chatSnapshot({ messages: data.messages, intakeSent: data.intakeSent, locked: data.locked });
    if (!snap.messages.length) return null;
    return snap;
  }

  /**
   * Draw tap answers into container. Single-choice sends on activate.
   * Multi-select toggles (aria-pressed) and Send submits the combination.
   * ask(text) is called only when a choice should be sent.
   */
  function renderQuick(container, spec, ask) {
    if (!container || !spec || !spec.items || !spec.items.length || typeof ask !== "function") return false;
    var doc = container.ownerDocument;
    var box = doc.createElement("div");
    box.className = "quick";
    box.setAttribute("role", "group");
    box.setAttribute("aria-label", spec.multi ? "Tap all that apply, then Send" : "Tap an answer");

    function mk(label, cls) {
      var b = doc.createElement("button");
      b.type = "button";
      b.className = "qbtn" + (cls ? " " + cls : "");
      b.textContent = label;
      box.appendChild(b);
      return b;
    }

    if (!spec.multi) {
      spec.items.forEach(function (label) {
        mk(label).addEventListener("click", function () { ask(label); });
      });
    } else {
      var hint = doc.createElement("p");
      hint.className = "quick-hint";
      hint.textContent = "Tap all that apply, then Send.";
      box.appendChild(hint);
      var picks = [];
      var buttons = [];
      var send = null;
      function paint() {
        buttons.forEach(function (entry) {
          var on = picks.indexOf(entry.label) !== -1;
          entry.btn.setAttribute("aria-pressed", on ? "true" : "false");
        });
        if (send) send.disabled = picks.length === 0;
      }
      function addChoice(label, cls) {
        var b = mk(label, cls);
        b.setAttribute("aria-pressed", "false");
        buttons.push({ label: label, btn: b });
        b.addEventListener("click", function () {
          var on = picks.indexOf(label) === -1;
          picks = toggleCheck(picks, label, on);
          paint();
        });
      }
      spec.items.forEach(function (label) { addChoice(label, ""); });
      addChoice("None of these", "qnone");
      send = mk("Send", "qsend");
      send.disabled = true;
      send.addEventListener("click", function () {
        var text = checkSendText(picks);
        if (text) ask(text);
      });
      box.addEventListener("keydown", function (e) {
        if (e.key !== "ArrowRight" && e.key !== "ArrowLeft" && e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        var all = Array.prototype.slice.call(box.querySelectorAll("button.qbtn"));
        var i = all.indexOf(doc.activeElement);
        if (i < 0) return;
        e.preventDefault();
        var dir = (e.key === "ArrowRight" || e.key === "ArrowDown") ? 1 : -1;
        var next = all[(i + dir + all.length) % all.length];
        if (next && next.focus) next.focus();
      });
    }
    container.appendChild(box);
    return true;
  }

  var api = {
    redactForStorage: redactForStorage,
    parseQuick: parseQuick,
    toggleCheck: toggleCheck,
    checkSendText: checkSendText,
    chartPrefill: chartPrefill,
    synopsisFromMessages: synopsisFromMessages,
    pregnancyFieldState: pregnancyFieldState,
    callbackPhoneError: callbackPhoneError,
    inlineFieldMessage: inlineFieldMessage,
    voiceEnabled: voiceEnabled,
    chatSnapshot: chatSnapshot,
    parseChatSnapshot: parseChatSnapshot,
    renderQuick: renderQuick,
  };

  root.IspryIntake = api;
  if (typeof module === "object" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
