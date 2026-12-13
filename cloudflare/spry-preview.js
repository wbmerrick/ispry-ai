// Free Cloudflare site: the Spry chat in the hero, full intake with no account.
// The conversation lives only in this tab (never saved). Sends the chat to
// /api/spry and streams the reply. Tap answers come from intake-ui.js
// (window.IspryIntake). At [READY] or [MEMBER] it shows Copy my summary,
// Book a $75 visit (iSpry patient portal on Akute) and Become a member.
(function () {
  "use strict";
  var I = window.IspryIntake;
  var idle = document.getElementById("composerIdle");
  var qIdle = document.getElementById("qIdle");
  var shell = document.getElementById("chatShell");
  var msgsEl = document.getElementById("msgs");
  var form = document.getElementById("composer");
  var q = document.getElementById("q");
  var sendBtn = document.getElementById("send");
  var idleStart = document.getElementById("idleStart");
  var starters = document.getElementById("starters");
  var resetBtn = document.getElementById("reset");
  var srLive = document.getElementById("srLive");
  var BOOK_URL = "https://ispry.akutehealth.com/appointments";
  var MEMBER_URL = "https://buy.stripe.com/9B65kF3CQ7P65PR51X7Zu05";
  var summaryText = "";
  var synopsisText = "";
  if (!idle || !shell || !msgsEl || !form) return;

  var history = [];
  var busy = false;
  var locked = false;

  // Same emergency words the full site screens in the browser; the server screens again.
  var EMERG = /chest (pain|pressure|tight|hurts)|crushing chest|heart attack|can'?t breathe|cannot breathe|trouble breathing|difficulty breathing|hard to breathe|short(ness)? of breath|stroke|face droop|slurred speech|overdose|poison|unconscious|passed out|fainted|seizure|severe bleeding|coughing (up )?blood|anaphyla|throat (is )?(closing|swelling)/i;
  var CRISIS = /suicid|kill myself|end my life|self[- ]?harm|want to die|hurt myself|cut myself|homicid|kill (him|her|them|someone|people)/i;
  var NEG = /\b(no|not|denies|deny|without|never|don'?t have|do not have|haven'?t had)\s+(\w+\s+){0,3}$/i;
  function flagged(re, s) {
    var r = new RegExp(re.source, "gi"), m;
    while ((m = r.exec(s))) { if (!NEG.test(s.slice(Math.max(0, m.index - 40), m.index))) return true; }
    return false;
  }

  function esc(s) {
    return String(s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; });
  }
  function strip(t) {
    return String(t || "")
      .replace(/\s*\[SPRY_INCOMPLETE\]/g, "")
      .replace(/^\s*\[(SYNOPSIS|WAITLIST|EMERGENCY|READY|MEMBER)\]\s*/i, "")
      .replace(/\s*\[(?:OPTIONS|CHECK)\s*:[^\]]*\]\s*/gi, "\n")
      .replace(/\s*\[(?:OPTIONS|CHECK)\b[^\]]*$/i, "")
      .trim();
  }
  function fmt(t) {
    var lines = esc(strip(t)).split("\n");
    var out = [], list = false;
    lines.forEach(function (l) {
      var b = /^\s*[-•*]\s+(.*)$/.exec(l);
      if (b) { if (!list) { out.push("<ul>"); list = true; } out.push("<li>" + b[1] + "</li>"); return; }
      if (list) { out.push("</ul>"); list = false; }
      if (l.trim()) out.push("<p>" + l + "</p>");
    });
    if (list) out.push("</ul>");
    return out.join("").replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>");
  }
  function scroll() { msgsEl.scrollTop = msgsEl.scrollHeight; }
  function announce(t) { if (srLive) { srLive.textContent = ""; setTimeout(function () { srLive.textContent = strip(t).slice(0, 1200); }, 60); } }
  function addMsg(role, html) {
    var d = document.createElement("div");
    d.className = "msg " + (role === "user" ? "u" : "a");
    d.innerHTML = '<span class="sr">' + (role === "user" ? "You said: " : "Spry said: ") + '</span><div class="msg-body">' + html + "</div>";
    msgsEl.appendChild(d); scroll();
    return d.querySelector(".msg-body");
  }
  function clearQuick() { Array.prototype.forEach.call(msgsEl.querySelectorAll(".quick"), function (n) { n.remove(); }); }
  function open() {
    if (shell.classList.contains("on")) return;
    shell.classList.add("on");
    if (idleStart) idleStart.classList.add("hide");
    if (starters) starters.classList.add("hide");
    // Bring the chat under the sticky header right away (the page may scroll smoothly by default).
    try { window.scrollTo({ top: Math.max(0, shell.getBoundingClientRect().top + window.scrollY - 90), behavior: "instant" }); } catch (e) {}
  }
  function lock() {
    locked = true;
    form.style.display = "none";
  }
  function emergency(text, crisis, both) {
    var d = document.createElement("div");
    d.className = "emerg"; d.setAttribute("role", "alert"); d.tabIndex = -1;
    d.innerHTML = '<span class="mono" style="color:var(--red2)">Spry | Safety check</span><h2>' +
      (crisis ? "Please get help now." : "This needs emergency care now.") + "</h2><p>" + esc(strip(text)) + "</p>" +
      (both
        ? '<div class="row"><a class="btn btn-red" href="tel:911">Call 911</a><a class="btn btn-ghost" href="tel:988">Call or text 988</a></div>'
        : crisis
        ? '<div class="row"><a class="btn btn-red" href="tel:988">Call or text 988</a><a class="btn btn-ghost" href="tel:911">Call 911</a></div>'
        : '<div class="row"><a class="btn btn-red" href="tel:911">Call 911</a><a class="btn btn-ghost" href="https://www.google.com/maps/search/emergency+room+near+me" target="_blank" rel="noopener">Find nearest ER</a></div>');
    msgsEl.appendChild(d); scroll(); lock();
    try { d.focus(); } catch (e) {}
  }
  function plain(t) {
    return strip(t).replace(/\*\*([^*]+)\*\*/g, "$1").replace(/^\s*Problem:/m, "Problem:").trim();
  }
  function copySummary(btn) {
    var text = "Spry intake summary (from ispry.ai, reported by the patient, not a diagnosis)\n\n" + summaryText;
    function done(ok) { btn.textContent = ok ? "Copied ✓" : "Select and copy the summary above"; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(function () { done(true); }, function () { done(false); });
    } else {
      var ta = document.createElement("textarea"); ta.value = text; ta.setAttribute("readonly", "");
      ta.style.position = "fixed"; ta.style.opacity = "0"; document.body.appendChild(ta); ta.select();
      var ok = false; try { ok = document.execCommand("copy"); } catch (e) {}
      ta.remove(); done(ok);
    }
  }
  function showNextSteps() {
    var old = msgsEl.querySelector(".next-steps"); if (old) old.remove();
    var b = document.createElement("div");
    b.className = "quick next-steps";
    b.innerHTML =
      '<button type="button" class="qbtn" data-act="copy">Copy my summary</button>' +
      '<a class="qbtn qsend" style="text-decoration:none" href="' + BOOK_URL + '" target="_blank" rel="noopener">Book a $75 visit</a>' +
      '<a class="qbtn" style="text-decoration:none" href="' + MEMBER_URL + '" target="_blank" rel="noopener">Become a member ($125/mo)</a>' +
      '<p class="mono" style="width:100%;margin:6px 2px 0;color:var(--mut2);font-size:12px">Copy the summary, then paste it in the reason-for-visit box when you book so your physician sees it.</p>';
    b.querySelector('[data-act="copy"]').addEventListener("click", function (e) { copySummary(e.currentTarget); });
    msgsEl.appendChild(b); scroll();
  }

  function ask(text) {
    text = String(text || "").trim();
    if (!text || busy || locked) return;
    open(); clearQuick();
    addMsg("user", fmt(text));
    history.push({ role: "user", content: text });
    var crisis = flagged(CRISIS, text);
    var medical = flagged(EMERG, text);
    if (crisis || medical) {
      var msg = medical
        ? "What you described can be an emergency. Call 911 or go to the nearest emergency room now. Do not wait for an online visit."
        : "You mentioned thoughts of harming yourself or others. Call or text 988 (Suicide & Crisis Lifeline) now. If you are in immediate danger, call 911.";
      if (medical && crisis) msg += " Because you also mentioned thoughts of harming yourself or others, call or text 988 as well.";
      // A medical emergency always leads with 911, even when 988 also applies.
      emergency(msg, crisis && !medical, crisis && medical);
      return;
    }
    busy = true; if (sendBtn) sendBtn.disabled = true;
    var body = addMsg("assistant", '<p class="mono" style="color:var(--mut2)">Spry is thinking…</p>');
    var reply = "";
    fetch("/api/spry", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ messages: history }) })
      .then(function (r) {
        var ct = r.headers.get("content-type") || "";
        if (!r.ok || ct.indexOf("application/json") !== -1) {
          return r.json().catch(function () { return {}; }).then(function (j) { throw new Error(j.message || "Spry is briefly unavailable. Please try again in a minute, or call or text (731) 415-0724. If this is an emergency, call 911."); });
        }
        if (!r.body || !r.body.getReader) return r.text().then(function (t) { reply = t; body.innerHTML = fmt(reply); });
        var rd = r.body.getReader(), dec = new TextDecoder();
        function pump() {
          return rd.read().then(function (x) {
            if (x.done) return;
            reply += dec.decode(x.value, { stream: true });
            body.innerHTML = fmt(reply) || '<p class="mono" style="color:var(--mut2)">Spry is thinking…</p>';
            scroll();
            return pump();
          });
        }
        return pump();
      })
      .then(function () {
        var cut = reply.indexOf("[SPRY_INCOMPLETE]");
        if (cut !== -1) {
          // Stopped early: show nothing partial and keep it out of the conversation.
          throw new Error("Spry got cut off. Please send that again, or call or text (731) 415-0724. If this is an emergency, call 911.");
        }
        reply = reply.trim();
        if (!reply) throw new Error("Spry didn't answer. Please try again.");
        history.push({ role: "assistant", content: reply });
        if (/^\[EMERGENCY\]/i.test(reply)) {
          body.parentNode.remove();
          var has988 = /988/.test(reply), has911 = /911 or go/i.test(reply);
          emergency(reply, has988 && !has911, has988 && has911);
          return;
        }
        body.innerHTML = fmt(reply);
        if (/^\[(SYNOPSIS|READY)\]/i.test(reply)) {
          var tag = document.createElement("span");
          tag.className = "mono"; tag.style.cssText = "display:block;color:var(--acc);margin-bottom:6px";
          tag.textContent = "Spry's summary (not a diagnosis)";
          body.insertBefore(tag, body.firstChild);
        }
        // synopsisText = the newest clinical summary ([SYNOPSIS] or [READY] plan), so a later
        // [MEMBER] invite never replaces the chart facts the physician needs.
        if (/^\[(SYNOPSIS|READY)\]/i.test(reply)) synopsisText = plain(reply);
        var done = /^\[(READY|MEMBER)\]/i.test(reply);
        if (/^\[READY\]/i.test(reply)) summaryText = synopsisText;
        else if (/^\[MEMBER\]/i.test(reply)) summaryText = (synopsisText ? synopsisText + "\n\n" : "") + plain(reply);
        announce(reply);
        var quick = I && I.parseQuick(reply);
        if (quick && I.renderQuick(msgsEl, quick, ask)) scroll();
        if (done) showNextSteps();
      })
      .catch(function (e) {
        // Drop the unanswered patient turn so a retry doesn't send it twice.
        if (history.length && history[history.length - 1].role === "user") history.pop();
        body.innerHTML = "<p>" + esc(e && e.message ? e.message : "Something went wrong. Please try again.") + "</p>";
      })
      .then(function () {
        // No auto-focus: on a phone it would pop the keyboard over the tap answers.
        busy = false; if (sendBtn) sendBtn.disabled = false;
      });
  }

  function grow(t) { t.style.height = "34px"; t.style.height = Math.min(t.scrollHeight, 160) + "px"; }
  [qIdle, q].forEach(function (t) {
    if (!t) return;
    t.addEventListener("input", function () { grow(t); });
    t.addEventListener("keydown", function (e) {
      if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); t.form.requestSubmit ? t.form.requestSubmit() : t.form.dispatchEvent(new Event("submit", { cancelable: true })); }
    });
  });
  idle.addEventListener("submit", function (e) { e.preventDefault(); var v = qIdle.value; qIdle.value = ""; grow(qIdle); ask(v); });
  form.addEventListener("submit", function (e) { e.preventDefault(); var v = q.value; q.value = ""; grow(q); ask(v); });
  Array.prototype.forEach.call(document.querySelectorAll("#chips .chip[data-q]"), function (c) {
    c.addEventListener("click", function () { ask(c.getAttribute("data-q")); });
  });
  if (resetBtn) resetBtn.addEventListener("click", function () {
    if (busy) return;
    history = []; summaryText = ""; synopsisText = ""; locked = false; msgsEl.innerHTML = ""; form.style.display = "";
    shell.classList.remove("on");
    if (idleStart) idleStart.classList.remove("hide");
    if (starters) starters.classList.remove("hide");
    if (qIdle) qIdle.focus();
  });
})();
