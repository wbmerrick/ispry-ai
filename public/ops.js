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

  async function init() {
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
