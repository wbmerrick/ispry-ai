// iSpry.ai — signed-in member home. Reads the Supabase session created on the homepage,
// then asks /api/member for membership status (Stripe) and visits this month (Akute).
// Nothing clinical is kept in this browser: the request text is sent once and cleared.
// The one exception is a visit-type slug in sessionStorage (this tab only) that picks the forms bundle.
(function (global) {
  "use strict";

  var STORAGE_KEY = "ispry_account_v1"; // account.js profile (first name only is used here)
  var sb = null;
  var token = "";
  var authCfg = null;
  var turnstileId = "";
  var turnstileLoad = null;

  function $(id) { return document.getElementById(id); }
  function show(el, on) { if (el) el.hidden = !on; }
  function text(id, s) { var el = $(id); if (el) el.textContent = s; }

  function httpsUrl(url, hosts) {
    try {
      var u = new URL(String(url || ""));
      if (u.protocol !== "https:") return "";
      if (hosts && hosts.indexOf(u.hostname.toLowerCase()) === -1) return "";
      return u.href;
    } catch (e) { return ""; }
  }
  var STRIPE_HOSTS = ["buy.stripe.com", "checkout.stripe.com", "billing.stripe.com"];

  function prettyDate(iso) {
    if (!iso) return "";
    var d = new Date(iso + "T12:00:00Z");
    if (isNaN(d)) return "";
    return d.toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });
  }

  function firstName() {
    try {
      var p = JSON.parse(localStorage.getItem(STORAGE_KEY) || "null");
      return p && p.first_name ? String(p.first_name).slice(0, 60) : "";
    } catch (e) { return ""; }
  }

  function action(label, href, ghost) {
    var a = document.createElement("a");
    a.className = "btn" + (ghost ? " btn-ghost" : "");
    a.textContent = label;
    a.href = href;
    a.rel = "noopener";
    return a;
  }

  function visitFeeNote() {
    var p = document.createElement("p");
    p.className = "form-note";
    p.style.flexBasis = "100%";
    p.style.margin = "0";
    p.textContent = "Full refund of the $75 visit fee if we find your request isn't right for Telehealth.";
    return p;
  }

  function signedOut() {
    token = "";
    text("mTitle", "Your iSpry home.");
    text("mLede", "Membership, visits, and requests to your physician in one place.");
    show($("mSignedIn"), false);
    show($("mSignedOut"), true);
  }

  function paintMembership(m, links) {
    var status = $("mMemStatus");
    var actions = $("mMemActions");
    actions.textContent = "";
    status.classList.remove("warn");
    var portal = httpsUrl(links.portal_url, STRIPE_HOSTS);
    var join = httpsUrl(links.join_url, STRIPE_HOSTS);
    var when = prettyDate(m.date);
    if (m.status === "active") {
      status.textContent = "Active";
      text("mMemSub", "$125 a month" + (when ? ". Renews " + when + "." : "."));
      if (portal) actions.appendChild(action("Manage billing", portal, true));
    } else if (m.status === "canceling") {
      status.textContent = "Ending";
      text("mMemSub", when ? "Your membership stays active through " + when + "." : "Your membership is set to end at the close of this billing period.");
      if (portal) actions.appendChild(action("Keep my membership", portal, true));
    } else if (m.status === "past_due") {
      status.textContent = "Payment failed";
      status.classList.add("warn");
      text("mMemSub", "Your last payment did not go through, so member visits aren't included. Update your card, pay $75 for a visit, or resubscribe.");
      if (portal) actions.appendChild(action("Update card", portal, false));
      var dueVisit = httpsUrl(links.visit_url, STRIPE_HOSTS);
      actions.appendChild(action(dueVisit ? "Pay $75 for a visit" : "Start a $75 visit", dueVisit || "/?offer=visit#ask", true));
      actions.appendChild(visitFeeNote());
      if (join) actions.appendChild(action("Resubscribe · $125/month", join, true));
    } else if (m.status === "inactive") {
      status.textContent = "Not active";
      status.classList.add("warn");
      text("mMemSub", "Your membership isn't active. A visit is $75, or you can resubscribe for $125 a month.");
      var offVisit = httpsUrl(links.visit_url, STRIPE_HOSTS);
      actions.appendChild(action(offVisit ? "Pay $75 for a visit" : "Start a $75 visit", offVisit || "/?offer=visit#ask", false));
      actions.appendChild(visitFeeNote());
      if (join) actions.appendChild(action("Resubscribe · $125/month", join, true));
    } else if (m.status === "none") {
      status.textContent = "Not a member";
      text("mMemSub", "No membership under this email. Visits are $75 each, or $125 a month covers up to 3 visits.");
      if (join) actions.appendChild(action("Join for $125/month", join, false));
    } else {
      status.textContent = "Unavailable";
      text("mMemSub", "We couldn't check your membership just now. Your billing page has the current status.");
      if (portal) actions.appendChild(action("Open billing", portal, true));
    }
  }

  function prettyStamp(iso) {
    var d = new Date(iso);
    if (isNaN(d)) return "";
    return d.toLocaleString("en-US", {
      month: "long", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZone: "America/Chicago",
    });
  }

  function paintInactive(message, links) {
    text("mInactiveMsg", message);
    var box = $("mInactiveActions");
    if (!box) return;
    box.textContent = "";
    var visit = links && httpsUrl(links.visit_url, STRIPE_HOSTS);
    var join = links && httpsUrl(links.join_url, STRIPE_HOSTS);
    box.appendChild(action(visit ? "Pay $75 for a visit" : "Start a $75 visit", visit || "/?offer=visit#ask", false));
    box.appendChild(visitFeeNote());
    if (join) box.appendChild(action("Resubscribe · $125/month", join, true));
    show($("mInactive"), true);
  }

  function paintVisits(v, m, links) {
    var member = typeof m.benefits === "boolean" ? m.benefits : (m.status === "active" || m.status === "canceling");
    if (v.used === null || v.used === undefined) {
      text("mVisStatus", member ? "Up to " + v.cap : "$75 each");
      text("mVisSub", member
        ? "Membership covers up to " + v.cap + " visits a month, up to 3 problems per visit."
        : (links && links.visit_mode === "payment_link"
          ? "One problem per visit. It does not renew."
          : "One problem per visit. Your card is authorized for $75, and iSpry charges it only after your physician accepts the request."));
      return;
    }
    if (member) {
      text("mVisStatus", v.left + " of " + v.cap + " left");
      text("mVisSub", v.used + " booked so far this month. Up to 3 problems per visit." +
        (v.left === 0 ? " Call the practice line if you need another visit before next month." : ""));
    } else {
      text("mVisStatus", v.used + " booked");
      text("mVisSub", "Visits are $75 each without a membership.");
    }
  }

  // Visit type from this tab's last intake (a fixed slug set by the homepage after handoff).
  function formsQuery() {
    try {
      var k = sessionStorage.getItem("ispry_forms_kind") || "";
      return /^[a-z-]{1,20}$/.test(k) ? "?forms=" + k : "";
    } catch (e) { return ""; }
  }

  function paintLinks(links) {
    var forms = httpsUrl(links.forms_url);
    var book = httpsUrl(links.booking_url);
    var chart = httpsUrl(links.chart_url);
    if (forms) {
      $("mFormsLink").href = forms;
      if (links.forms_kind) {
        text("mFormsTitle", "Forms for your visit");
        text("mFormsSub", "Address, preferred pharmacy, and the form for this visit.");
      }
      show($("mStepForms"), true);
    }
    if (book) { $("mBookLink").href = book; show($("mStepBook"), true); }
    if (chart) $("mChartLink").href = chart;
    var portal = httpsUrl(links.portal_url, STRIPE_HOSTS);
    if (portal) $("mPortalLink").href = portal;
  }

  async function load(session) {
    token = session.access_token;
    var name = firstName();
    text("mTitle", name ? "Hi, " + name + "." : "Welcome back.");
    text("mLede", "Loading your membership and visits…");
    text("mEmail", "Signed in as " + (session.user && session.user.email ? session.user.email : "your account"));
    show($("mSignedOut"), false);
    show($("mSignedIn"), true);
    var r, data;
    try {
      r = await fetch("/api/member" + formsQuery(), { headers: { Accept: "application/json", Authorization: "Bearer " + token } });
      data = await r.json();
    } catch (e) { r = null; }
    if (r && r.status === 401) return signedOut();
    if (!r || !r.ok || !data) {
      text("mLede", "We couldn't load your membership and visits just now. Everything below still works.");
      text("mMemStatus", "Unavailable");
      text("mVisStatus", "Unavailable");
      show($("mReqForm"), true);
      return;
    }
    text("mLede", "Membership, visits, and requests to your physician in one place.");
    paintMembership(data.membership, data.links);
    paintVisits(data.visits, data.membership, data.links);
    paintLinks(data.links);
    paintRefill(data.refill_reminders);
    var benefits = data.membership && data.membership.benefits === true;
    var question = data.visit_question || {};
    var knownOff = data.membership && data.membership.benefits === false && data.membership.status !== "unknown";
    if (benefits || !knownOff) {
      show($("mVisitQ"), false);
      show($("mInactive"), false);
      text("mReqIntro", "For refills, a follow-up on a recent visit, or a quick question. A new problem needs a new visit with Spry.");
      show($("mReqForm"), data.chart_linked !== false);
      show($("mNoChart"), data.chart_linked === false);
      show($("mCheckin"), benefits && data.chart_linked !== false);
    } else if (question.open) {
      show($("mReqForm"), false);
      show($("mNoChart"), false);
      show($("mInactive"), false);
      var until = prettyStamp(question.until);
      text("mReqIntro", "A question about the visit you already paid for. A new problem needs a new visit.");
      text("mVisitQSub", until
        ? "You can send a follow-up question about this visit until " + until + " CT. A new problem needs a new visit."
        : "You can send a follow-up question about this visit for a limited time. A new problem needs a new visit.");
      show($("mVisitQ"), data.chart_linked !== false);
      show($("mNoChart"), data.chart_linked === false);
      mountTurnstile();
    } else {
      show($("mReqForm"), false);
      show($("mVisitQ"), false);
      show($("mNoChart"), false);
      text("mReqIntro", "A new problem needs a new visit with Spry.");
      var inactive = data.membership.status === "past_due"
        ? "Your last payment did not go through, so requests to your physician aren't included. Update your card, pay $75 for a visit, or resubscribe."
        : "Your membership isn't active, so requests to your physician aren't included. Pay $75 for a visit, or resubscribe for $125 a month.";
      if (question.reason === "closed") inactive += " The follow-up window for your last visit has closed.";
      paintInactive(inactive, data.links);
    }
    loadReceipts();
  }

  function paintRefill(pref) {
    var box = $("mRefillOpt");
    if (!box) return;
    box.checked = Boolean(pref && pref.opted_in);
  }

  function ensureTurnstileScript() {
    if (!authCfg || !authCfg.turnstile_site_key) return Promise.resolve(false);
    if (global.turnstile) return Promise.resolve(true);
    if (turnstileLoad) return turnstileLoad;
    turnstileLoad = new Promise(function (resolve) {
      var s = document.createElement("script");
      s.src = "https://challenges.cloudflare.com/turnstile/v0/api.js?render=explicit";
      s.async = true;
      s.onload = function () { resolve(!!global.turnstile); };
      s.onerror = function () { turnstileLoad = null; resolve(false); };
      document.head.appendChild(s);
    });
    return turnstileLoad;
  }

  function mountTurnstile() {
    ensureTurnstileScript().then(function (ok) {
      var el = $("mVisitTurnstile");
      if (!ok || !el || !global.turnstile || turnstileId) return;
      try {
        turnstileId = global.turnstile.render(el, { sitekey: authCfg.turnstile_site_key, theme: "dark" });
      } catch (e) {
        turnstileId = "";
      }
    });
  }

  function visitMsg(s, cls) {
    var el = $("mVisitQMsg");
    if (!el) return;
    el.textContent = s;
    el.className = "m-msg" + (cls ? " " + cls : "");
  }

  async function onVisitQuestion(e) {
    e.preventDefault();
    var message = $("mVisitQMessage").value.trim();
    if (message.length < 10) { visitMsg("Add a sentence or two so your physician knows what you need.", "err"); $("mVisitQMessage").focus(); return; }
    if (!$("mVisitQTN").checked) { visitMsg("Confirm you are in Tennessee right now.", "err"); $("mVisitQTN").focus(); return; }
    var ts = "";
    if (authCfg && authCfg.turnstile_site_key) {
      try { ts = turnstileId && global.turnstile ? (global.turnstile.getResponse(turnstileId) || "") : ""; } catch (err) { ts = ""; }
      if (!ts) { visitMsg("Confirm you are a person, then send again.", "err"); return; }
    }
    var btn = $("mVisitQSend");
    btn.disabled = true;
    visitMsg("Sending…");
    try {
      var s = await sb.auth.getSession();
      var fresh = s && s.data && s.data.session;
      if (!fresh) { signedOut(); return; }
      var r = await fetch("/api/member", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + fresh.access_token },
        body: JSON.stringify({
          kind: "question",
          message: message,
          in_tennessee: true,
          website: $("mVisitQWebsite").value,
          turnstile_token: ts,
        }),
      });
      var data = await r.json().catch(function () { return null; });
      if (r.status === 401) { signedOut(); return; }
      if (r.ok) {
        $("mVisitQForm").reset();
        if (turnstileId && global.turnstile) { try { global.turnstile.reset(turnstileId); } catch (err) {} }
        visitMsg("Sent. Your physician will see it with your chart and follow up from the practice.", "ok");
      } else if (data && data.error === "no_chart") {
        show($("mVisitQ"), false);
        show($("mNoChart"), true);
      } else if (data && (data.code === "question_window_closed" || data.code === "visit_refunded" || data.code === "visit_ineligible")) {
        show($("mVisitQ"), false);
        paintInactive(data.error, { visit_url: data.visit_url, join_url: "" });
      } else if (data && data.error === "bot_check") {
        visitMsg("Confirm you are a person, then send again.", "err");
        if (turnstileId && global.turnstile) { try { global.turnstile.reset(turnstileId); } catch (err) {} }
      } else if (data && data.error === "not_configured") {
        visitMsg("Questions aren't available right now. Please call (731) 415-0724.", "err");
      } else {
        visitMsg((data && data.error) || "That didn't send. Please try again, or call (731) 415-0724.", "err");
      }
    } catch (ex) {
      visitMsg("That didn't send. Check your connection and try again.", "err");
    } finally {
      btn.disabled = false;
    }
  }

  async function onRefillOpt() {
    var box = $("mRefillOpt");
    if (!box) return;
    var want = box.checked;
    box.disabled = true;
    try {
      var s = await sb.auth.getSession();
      var fresh = s && s.data && s.data.session;
      if (!fresh) { signedOut(); return; }
      var r = await fetch("/api/member", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + fresh.access_token },
        body: JSON.stringify({ action: "refill_pref", opted_in: want, website: "" }),
      });
      var data = await r.json().catch(function () { return null; });
      if (r.status === 401) { signedOut(); return; }
      if (!r.ok) box.checked = !want;
      else box.checked = Boolean(data && data.refill_reminders && data.refill_reminders.opted_in);
    } catch (e) {
      box.checked = !want;
    } finally {
      box.disabled = false;
    }
  }

  function receiptRow(item) {
    var li = document.createElement("li");
    var label = document.createElement("span");
    var title = document.createElement("span");
    title.textContent = item.kind === "membership" ? "Membership" : "One-time visit";
    var small = document.createElement("small");
    small.textContent = item.date + " · " + item.amount + " · Telehealth medical visit";
    label.appendChild(title);
    label.appendChild(small);
    var btn = document.createElement("button");
    btn.type = "button";
    btn.className = "btn btn-ghost";
    btn.textContent = "Download receipt";
    btn.addEventListener("click", function () { downloadReceipt(item.id, btn); });
    li.appendChild(label);
    li.appendChild(btn);
    return li;
  }

  async function loadReceipts() {
    var list = $("mReceipts");
    var empty = $("mReceiptsEmpty");
    var msg = $("mReceiptsMsg");
    if (!list) return;
    list.textContent = "";
    if (msg) { msg.textContent = ""; msg.className = "m-msg"; }
    try {
      var r = await fetch("/api/receipt", { headers: { Accept: "application/json", Authorization: "Bearer " + token } });
      var data = await r.json().catch(function () { return null; });
      if (r.status === 401) return;
      if (!r.ok || !data) {
        if (msg) { msg.textContent = "Receipts aren't available right now."; msg.className = "m-msg err"; }
        return;
      }
      var rows = Array.isArray(data.receipts) ? data.receipts : [];
      show(empty, rows.length === 0);
      rows.forEach(function (item) {
        if (!item || !item.id || !item.amount || !item.date) return;
        list.appendChild(receiptRow(item));
      });
    } catch (e) {
      if (msg) { msg.textContent = "Receipts aren't available right now."; msg.className = "m-msg err"; }
    }
  }

  async function downloadReceipt(id, btn) {
    if (!/^(in|ch)_[A-Za-z0-9]{8,80}$/.test(id)) return;
    btn.disabled = true;
    try {
      var s = await sb.auth.getSession();
      var fresh = s && s.data && s.data.session;
      if (!fresh) { signedOut(); return; }
      var r = await fetch("/api/receipt?id=" + encodeURIComponent(id), {
        headers: { Accept: "text/html", Authorization: "Bearer " + fresh.access_token },
      });
      if (r.status === 401) { signedOut(); return; }
      if (!r.ok) {
        var msg = $("mReceiptsMsg");
        if (msg) { msg.textContent = "That receipt isn't available."; msg.className = "m-msg err"; }
        return;
      }
      var html = await r.text();
      var blob = new Blob([html], { type: "text/html" });
      var a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = "ispry-receipt.html";
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(a.href);
    } catch (e) {
      var err = $("mReceiptsMsg");
      if (err) { err.textContent = "That receipt didn't download. Please try again."; err.className = "m-msg err"; }
    } finally {
      btn.disabled = false;
    }
  }

  function reqMsg(s, cls) {
    var el = $("mReqMsg");
    el.textContent = s;
    el.className = "m-msg" + (cls ? " " + cls : "");
  }

  async function onRequest(e) {
    e.preventDefault();
    var kind = $("mKind").value;
    var message = $("mMessage").value.trim();
    if (!kind) { reqMsg("Choose what this request is about.", "err"); $("mKind").focus(); return; }
    if (message.length < 10) { reqMsg("Add a sentence or two so your physician knows what you need.", "err"); $("mMessage").focus(); return; }
    if (!$("mTN").checked) { reqMsg("Confirm you are in Tennessee right now.", "err"); $("mTN").focus(); return; }
    var btn = $("mReqSend");
    btn.disabled = true;
    reqMsg("Sending…");
    try {
      // Refresh the session so a long-open tab does not send an expired token.
      var s = await sb.auth.getSession();
      var fresh = s && s.data && s.data.session;
      if (!fresh) { signedOut(); return; }
      var r = await fetch("/api/member", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + fresh.access_token },
        body: JSON.stringify({ kind: kind, message: message, in_tennessee: true, website: $("mWebsite").value }),
      });
      var data = await r.json().catch(function () { return null; });
      if (r.status === 401) { signedOut(); return; }
      if (r.ok) {
        $("mReqForm").reset();
        reqMsg("Sent. Your physician will see it with your chart and follow up from the practice.", "ok");
      } else if (r.status === 402 && data && data.code === "membership_inactive") {
        show($("mReqForm"), false);
        paintInactive(data.error, { visit_url: data.visit_url, join_url: data.join_url });
      } else if (data && data.error === "no_chart") {
        show($("mReqForm"), false);
        show($("mNoChart"), true);
      } else if (data && data.error === "not_configured") {
        reqMsg("Requests are not available right now. Please call (731) 415-0724.", "err");
      } else {
        reqMsg((data && data.error) || "That didn't send. Please try again, or call (731) 415-0724.", "err");
      }
    } catch (ex) {
      reqMsg("That didn't send. Check your connection and try again.", "err");
    } finally {
      btn.disabled = false;
    }
  }

  function ckMsg(s, cls) {
    var el = $("mCkMsg");
    el.textContent = s;
    el.className = "m-msg" + (cls ? " " + cls : "");
  }

  function checkedValues(form, name) {
    var out = [];
    var boxes = form.querySelectorAll('input[name="' + name + '"]');
    for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) out.push(boxes[i].value);
    return out;
  }

  function onCheckinChange() {
    var form = $("mCheckinForm");
    var med = $("mCkMed").value;
    show($("mCkMedMore"), Boolean(med) && med !== "none");
    show($("mCkUrgent"), checkedValues(form, "warn").length > 0);
  }

  async function onCheckin(e) {
    e.preventDefault();
    var form = $("mCheckinForm");
    var med = $("mCkMed").value;
    var weight = $("mCkWeight").value.trim();
    var missed = med === "none" ? "na" : $("mCkMissed").value;
    if (weight && (!(Number(weight) >= 70) || !(Number(weight) <= 800))) { ckMsg("Enter your weight in pounds, from 70 to 800, or leave it blank.", "err"); $("mCkWeight").focus(); return; }
    if (!med) { ckMsg("Choose the GLP-1 you take, or Not taking a GLP-1.", "err"); $("mCkMed").focus(); return; }
    if (!missed) { ckMsg("Tell your physician about missed doses.", "err"); $("mCkMissed").focus(); return; }
    if (!$("mCkTN").checked) { ckMsg("Confirm you are in Tennessee right now.", "err"); $("mCkTN").focus(); return; }
    var btn = $("mCkSend");
    btn.disabled = true;
    ckMsg("Sending…");
    try {
      var s = await sb.auth.getSession();
      var fresh = s && s.data && s.data.session;
      if (!fresh) { signedOut(); return; }
      var r = await fetch("/api/member", {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: "Bearer " + fresh.access_token },
        body: JSON.stringify({
          action: "checkin",
          weight_lb: weight,
          medication: med,
          dose: med === "none" ? "" : $("mCkDose").value.trim(),
          missed: missed,
          side_effects: checkedValues(form, "side"),
          warnings: checkedValues(form, "warn"),
          note: $("mCkNote").value.trim(),
          in_tennessee: true,
          website: $("mCkWebsite").value,
        }),
      });
      var data = await r.json().catch(function () { return null; });
      if (r.status === 401) { signedOut(); return; }
      if (r.ok) {
        form.reset();
        onCheckinChange();
        ckMsg(data && data.urgent && data.message
          ? data.message
          : "Sent. Your physician will see it with your chart. It did not use one of your visits.", data && data.urgent ? "err" : "ok");
      } else if (r.status === 402 && data && data.code === "membership_inactive") {
        show($("mCheckin"), false);
        paintInactive(data.error, { visit_url: data.visit_url, join_url: data.join_url });
      } else if (data && data.error === "no_chart") {
        show($("mCheckin"), false);
        show($("mNoChart"), true);
      } else if (data && data.error === "not_configured") {
        ckMsg("Check-ins are not available right now. Please call (731) 415-0724.", "err");
      } else {
        ckMsg((data && data.error) || "That didn't send. Please try again, or call (731) 415-0724.", "err");
      }
    } catch (ex) {
      ckMsg("That didn't send. Check your connection and try again, or call (731) 415-0724.", "err");
    } finally {
      btn.disabled = false;
    }
  }

  async function init() {
    $("mReqForm").addEventListener("submit", onRequest);
    var ckForm = $("mCheckinForm");
    if (ckForm) {
      ckForm.addEventListener("submit", onCheckin);
      ckForm.addEventListener("change", onCheckinChange);
    }
    var visitForm = $("mVisitQForm");
    if (visitForm) visitForm.addEventListener("submit", onVisitQuestion);
    var refillBox = $("mRefillOpt");
    if (refillBox) refillBox.addEventListener("change", onRefillOpt);
    $("mSignOut").addEventListener("click", function () {
      try { localStorage.removeItem(STORAGE_KEY); } catch (e) {}
      var done = function () { global.location.href = "/"; };
      if (sb) sb.auth.signOut().then(done, done); else done();
    });
    var cfg = null;
    try {
      var r = await fetch("/api/auth-config", { headers: { Accept: "application/json" } });
      cfg = r.ok ? await r.json() : null;
      authCfg = cfg;
    } catch (e) { cfg = null; }
    var createClient = global.supabase && (global.supabase.createClient || (global.supabase.default && global.supabase.default.createClient));
    if (!cfg || !cfg.configured || typeof createClient !== "function") return signedOut();
    try {
      sb = createClient(cfg.supabase_url, cfg.anon_key, {
        auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: "implicit" },
      });
      var s = await sb.auth.getSession();
      var session = s && s.data && s.data.session;
      if (!session || !session.user) return signedOut();
      await load(session);
    } catch (e) {
      signedOut();
    }
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
