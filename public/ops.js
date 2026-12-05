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

  async function init() {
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
