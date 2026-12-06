// Practice metrics. Renders counts from /api/ops. Does not print an email or a name.
(function (global) {
  "use strict";

  var sb = null;
  var days = 30;

  function $(id) { return document.getElementById(id); }
  function text(id, value) { var el = $(id); if (el) el.textContent = value; }
  function show(el, on) { if (el) el.hidden = !on; }

  function num(value) {
    if (value === null || value === undefined || value === "") return "—";
    var n = Number(value);
    if (!Number.isFinite(n)) return "—";
    return String(Math.round(n * 10000) / 10000);
  }

  function rate(block) {
    if (!block || !block.decided) return "—";
    return num(block.ineligible) + " / " + num(block.decided);
  }

  function paint(data) {
    var review = data.time_to_review || {};
    var funnel = data.funnel || {};
    text("opsMedian", num(review.median_minutes));
    text("opsP90", num(review.p90_minutes));
    text("opsIneligible", rate(data.ineligible_rate));
    text("opsRefunds", num(data.refunds));
    text("opsVoids", num(data.voids));
    text("opsExpired", num(data.expired_authorizations));
    text("opsSpry", num(funnel.spry_calls));
    text("opsHandoff", num(funnel.handoffs));
    text("opsQueued", num(funnel.queued_for_review));
    text("opsStale", num(data.stale_alerts_sent));
    text("opsExpiry", num(data.auth_expiry_alerts_sent));
    var body = $("opsDays");
    body.textContent = "";
    var rows = Array.isArray(data.requests_per_day) ? data.requests_per_day : [];
    rows.forEach(function (row) {
      if (!row || !/^\d{4}-\d{2}-\d{2}$/.test(String(row.day || ""))) return;
      var tr = document.createElement("tr");
      var day = document.createElement("td");
      var count = document.createElement("td");
      day.textContent = row.day;
      count.textContent = num(row.count);
      tr.appendChild(day);
      tr.appendChild(count);
      body.appendChild(tr);
    });
    show($("opsEmpty"), rows.length === 0);
    text("opsMsg", data.truncated ? "This window was capped at 1,000 rows." : "");
    paintSources(data.sources);
  }

  var SOURCE_STAGES = ["visit", "chat", "signup", "intake", "checkout", "paid"];
  function paintSources(sources) {
    var body = $("opsSources");
    if (!body) return;
    body.textContent = "";
    var empty = $("opsSourcesEmpty");
    if (sources === null || sources === undefined) {
      if (empty) { empty.textContent = "Source tracking is not switched on yet (the database table is missing)."; show(empty, true); }
      return;
    }
    var list = Array.isArray(sources) ? sources : [];
    list.forEach(function (row) {
      if (!row || !/^[a-z0-9-]{1,24}$/.test(String(row.source || ""))) return;
      var tr = document.createElement("tr");
      var name = document.createElement("td");
      name.textContent = row.source;
      tr.appendChild(name);
      SOURCE_STAGES.forEach(function (stage) {
        var td = document.createElement("td");
        td.textContent = num(row[stage]);
        tr.appendChild(td);
      });
      body.appendChild(tr);
    });
    if (empty) { empty.textContent = "No tracked-link visits in this window yet."; show(empty, list.length === 0); }
  }

  function initLinkMaker() {
    var pick = $("opsLinkSource");
    var out = $("opsLinkOut");
    var copy = $("opsLinkCopy");
    if (!pick || !out) return;
    pick.addEventListener("change", function () { out.value = "https://ispry.ai/?src=" + pick.value; });
    if (copy) copy.addEventListener("click", async function () {
      try { await navigator.clipboard.writeText(out.value); copy.textContent = "Copied"; }
      catch (e) { out.select(); copy.textContent = "Press Ctrl/Cmd+C"; }
      setTimeout(function () { copy.textContent = "Copy"; }, 2000);
    });
  }

  function signedOut() {
    text("opsTitle", "Practice metrics");
    text("opsLede", "Sign in with the physician account to see counts.");
    show($("opsApp"), false);
  }

  async function load() {
    var session = await sb.auth.getSession();
    var fresh = session && session.data && session.data.session;
    if (!fresh || !fresh.access_token) return signedOut();
    text("opsLede", "Loading counts…");
    show($("opsApp"), true);
    var response;
    try {
      response = await fetch("/api/ops?days=" + days, {
        headers: { Accept: "application/json", Authorization: "Bearer " + fresh.access_token },
      });
    } catch (e) {
      text("opsLede", "Counts are unavailable right now.");
      return;
    }
    if (response.status === 401) return signedOut();
    if (response.status === 403) {
      text("opsLede", "This page is for the iSpry physician.");
      show($("opsApp"), false);
      return;
    }
    if (!response.ok) {
      text("opsLede", "Counts are unavailable right now.");
      return;
    }
    var data = await response.json();
    text("opsLede", "Last " + (data.window_days === 7 || data.window_days === 90 ? data.window_days : 30) + " days.");
    paint(data);
  }

  var PRICE_LABEL = {
    ok: "correct",
    inline: "set in code",
    wrong_amount: "WRONG AMOUNT",
    wrong_interval: "WRONG INTERVAL",
    inactive: "INACTIVE",
    not_found: "NOT FOUND",
    no_permission: "key cannot read prices",
    unknown: "could not check",
  };
  var PERM_LABEL = { ok: "OK", missing: "MISSING", invalid_key: "KEY REJECTED", unknown: "could not check" };

  function li(list, line) {
    var item = document.createElement("li");
    item.textContent = line;
    list.appendChild(item);
  }

  function priceLine(label, p) {
    if (!p) return label + ": not checked";
    var amt = p.amount_usd === null || p.amount_usd === undefined ? "" : " $" + num(p.amount_usd) + (p.interval ? "/" + p.interval : "");
    return label + amt + " — " + (PRICE_LABEL[p.status] || p.status);
  }

  async function checkStripe() {
    var list = $("opsStripeList");
    list.textContent = "";
    text("opsStripeMsg", "Checking Stripe…");
    var session = await sb.auth.getSession();
    var fresh = session && session.data && session.data.session;
    if (!fresh || !fresh.access_token) return signedOut();
    var response;
    try {
      response = await fetch("/api/ops?check=stripe", {
        headers: { Accept: "application/json", Authorization: "Bearer " + fresh.access_token },
      });
    } catch (e) { response = null; }
    if (!response || !response.ok) {
      text("opsStripeMsg", "The Stripe check is unavailable right now.");
      return;
    }
    var data = (await response.json()).stripe || {};
    if (!data.key_configured) {
      text("opsStripeMsg", "STRIPE_SECRET_KEY is not set in Vercel.");
      return;
    }
    text("opsStripeMsg", data.ready ? "Stripe is ready." : "Stripe needs attention. See the items below.");
    li(list, "Key: " + data.key_mode + " " + data.key_kind + (data.key_mode === "live" ? "" : " — production needs a live key"));
    li(list, "Webhook signing secret: " + (data.webhook_secret_configured ? "set" : "NOT SET"));
    (data.permissions || []).forEach(function (p) {
      li(list, (PERM_LABEL[p.status] || p.status) + " — " + p.need);
    });
    li(list, priceLine("Membership price", data.membership_price));
    li(list, priceLine("Visit price", data.visit_price));
  }

  var LAB_STATUS = {
    not_found: "No match in this lab's catalog. Ask Akute support for the code.",
    lookup_failed: "Akute did not answer. Try again in a minute.",
    key_rejected: "Akute rejected the API key.",
  };
  var LAB_ERROR = {
    akute_key_missing: "AKUTE_API_KEY is not set in Vercel.",
    akute_key_rejected: "Akute rejected the API key. Check AKUTE_API_KEY in Vercel.",
    performer_missing: "Enter the lab performer ID from Akute support, or set AKUTE_LAB_PERFORMER_ID in Vercel.",
    performer_invalid: "That performer ID does not look right. It is letters, numbers, and dashes, like f-1234abcd.",
  };
  var labPicks = {};

  function paintLabJson() {
    var out = {};
    Object.keys(labPicks).forEach(function (id) { if (labPicks[id]) out[id] = [labPicks[id]]; });
    $("opsLabJson").value = JSON.stringify(out, null, 2);
    show($("opsLabOut"), Object.keys(out).length > 0);
  }

  function labCard(panel) {
    var box = document.createElement("div");
    box.className = "ops-lab";
    var h = document.createElement("h3");
    h.textContent = panel.label;
    box.appendChild(h);
    if (!panel.candidates || !panel.candidates.length) {
      var p = document.createElement("p");
      p.className = "ops-note";
      p.textContent = LAB_STATUS[panel.status] || "No match.";
      box.appendChild(p);
      return box;
    }
    panel.candidates.forEach(function (c, i) {
      var label = document.createElement("label");
      var radio = document.createElement("input");
      radio.type = "radio";
      radio.name = "lab-" + panel.id;
      radio.checked = i === 0;
      radio.addEventListener("change", function () { labPicks[panel.id] = c; paintLabJson(); });
      var span = document.createElement("span");
      span.textContent = c.display + " ";
      var code = document.createElement("code");
      code.textContent = "code " + c.code;
      span.appendChild(code);
      label.appendChild(radio);
      label.appendChild(span);
      box.appendChild(label);
    });
    labPicks[panel.id] = panel.candidates[0];
    return box;
  }

  async function findLabCodes() {
    var list = $("opsLabList");
    list.textContent = "";
    labPicks = {};
    show($("opsLabOut"), false);
    text("opsLabMsg", "Searching Akute's lab catalog…");
    var session = await sb.auth.getSession();
    var fresh = session && session.data && session.data.session;
    if (!fresh || !fresh.access_token) return signedOut();
    var performer = ($("opsLabPerformer").value || "").trim();
    var response;
    try {
      response = await fetch("/api/ops?check=lab_codes" + (performer ? "&performer=" + encodeURIComponent(performer) : ""), {
        headers: { Accept: "application/json", Authorization: "Bearer " + fresh.access_token },
      });
    } catch (e) { response = null; }
    if (!response || !response.ok) {
      text("opsLabMsg", "The lab code search is unavailable right now.");
      return;
    }
    var data = (await response.json()).labs || {};
    if (data.error && !(data.panels || []).length) {
      text("opsLabMsg", LAB_ERROR[data.error] || "The lab code search could not run.");
      return;
    }
    var found = (data.panels || []).filter(function (p) { return p.candidates && p.candidates.length; }).length;
    text("opsLabMsg", (LAB_ERROR[data.error] ? LAB_ERROR[data.error] + " " : "") +
      "Found codes for " + found + " of " + (data.panels || []).length + " tests at lab " + data.performer_id +
      " (" + data.environment + "). The first match is pre-selected; change it if a better one is listed.");
    (data.panels || []).forEach(function (panel) { list.appendChild(labCard(panel)); });
    paintLabJson();
  }

  async function init() {
    initLinkMaker();
    var labBtn = $("opsLabBtn");
    if (labBtn) labBtn.addEventListener("click", function () { findLabCodes(); });
    var labCopy = $("opsLabCopy");
    if (labCopy) labCopy.addEventListener("click", async function () {
      try { await navigator.clipboard.writeText($("opsLabJson").value); labCopy.textContent = "Copied"; }
      catch (e) { $("opsLabJson").select(); labCopy.textContent = "Press Ctrl/Cmd+C"; }
      setTimeout(function () { labCopy.textContent = "Copy"; }, 2000);
    });
    var stripeBtn = $("opsStripeBtn");
    if (stripeBtn) stripeBtn.addEventListener("click", function () { checkStripe(); });
    document.querySelectorAll("[data-days]").forEach(function (button) {
      button.addEventListener("click", function () {
        days = Number(button.getAttribute("data-days")) || 30;
        document.querySelectorAll("[data-days]").forEach(function (other) {
          other.setAttribute("aria-pressed", other === button ? "true" : "false");
        });
        load();
      });
    });
    var cfg = null;
    try {
      var r = await fetch("/api/auth-config", { headers: { Accept: "application/json" } });
      cfg = r.ok ? await r.json() : null;
    } catch (e) { cfg = null; }
    var createClient = global.supabase && (global.supabase.createClient || (global.supabase.default && global.supabase.default.createClient));
    if (!cfg || !cfg.configured || typeof createClient !== "function") return signedOut();
    sb = createClient(cfg.supabase_url, cfg.anon_key, {
      auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: "implicit" },
    });
    await load();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})(window);
