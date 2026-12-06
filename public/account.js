// iSpry.ai — account gate (Supabase email+password; magic-link fallback + local profile).
// Profile fields: first_name, last_name, email, age, sex, in_tennessee (+ password for auth).
// Account sex is sex at birth, stored as male or female. The visit filing form asks again, offers Other, and collects date of birth.
// Recovery: forgot email (username = email) + forgot password via Supabase reset link.
// Education chat is NOT stored here — only the account profile. Passwords never go in localStorage.
(function (global) {
  "use strict";

  global.va = global.va || function () { (global.vaq = global.vaq || []).push(arguments); };
  function trackAcct(name, props) {
    try { if (global.va) global.va("event", { name: name, data: props || {} }); } catch (e) {}
    try { (global.ispryq = global.ispryq || []).push(name); } catch (e) {}
  }

  var STORAGE_KEY = "ispry_account_v1";
  var PENDING_KEY = "ispry_pending_pathway";
  var PENDING_PROFILE_KEY = "ispry_pending_profile";
  var sb = null;
  var cfg = null;
  var profile = null;
  var onReady = [];
  var modalEl = null;
  var authListenerBound = false;

  function loadLocal() {
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      var p = JSON.parse(raw);
      if (!p || !p.email || !p.first_name) return null;
      return p;
    } catch (e) {
      return null;
    }
  }
  function saveLocal(p) {
    profile = p;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(p));
    } catch (e) { /* private mode */ }
  }
  function clearLocal() {
    profile = null;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (e) {}
  }

  function getPendingPathway() {
    try {
      var raw = sessionStorage.getItem(PENDING_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }
  function setPendingPathway(obj) {
    try {
      if (!obj) sessionStorage.removeItem(PENDING_KEY);
      else sessionStorage.setItem(PENDING_KEY, JSON.stringify(obj));
    } catch (e) {}
  }

  function getPendingProfile() {
    try {
      var raw = sessionStorage.getItem(PENDING_PROFILE_KEY);
      return raw ? JSON.parse(raw) : null;
    } catch (e) {
      return null;
    }
  }
  function setPendingProfile(obj) {
    try {
      if (!obj) sessionStorage.removeItem(PENDING_PROFILE_KEY);
      else sessionStorage.setItem(PENDING_PROFILE_KEY, JSON.stringify(obj));
    } catch (e) {}
  }

  function redirectTo() {
    try {
      var host = String(global.location.hostname || "").toLowerCase();
      // Keep confirmation / magic links on the public site when patients are already there.
      if (host === "ispry.ai" || host === "www.ispry.ai") return "https://ispry.ai/";
      return global.location.origin + "/";
    } catch (e) {
      return "https://ispry.ai/";
    }
  }

  function parseAuthParams() {
    var out = {};
    try {
      var search = new URLSearchParams(String(global.location.search || "").replace(/^\?/, ""));
      search.forEach(function (v, k) {
        out[k] = v;
      });
    } catch (e) {}
    try {
      var raw = String(global.location.hash || "").replace(/^#/, "");
      if (raw) {
        var hash = new URLSearchParams(raw);
        hash.forEach(function (v, k) {
          if (out[k] == null) out[k] = v;
        });
      }
    } catch (e) {}
    return out;
  }

  function hasAuthCallback() {
    var p = parseAuthParams();
    return !!(p.access_token || p.refresh_token || p.code || p.error || p.error_description);
  }

  function isRecoveryCallback() {
    var p = parseAuthParams();
    return String(p.type || "").toLowerCase() === "recovery";
  }

  function authErrorFromUrl() {
    var p = parseAuthParams();
    if (!p.error && !p.error_description) return null;
    var desc = String(p.error_description || p.error || "")
      .replace(/\+/g, " ")
      .trim();
    if (/otp_expired|expired/i.test(desc)) {
      return "That email link expired. Resend the email, then open the newest link.";
    }
    if (/access_denied|denied/i.test(desc)) {
      return "Email confirmation was denied. Resend the email and try again.";
    }
    return desc || "Email confirmation failed. Resend the email and try again.";
  }

  function clearAuthUrl() {
    try {
      if (!hasAuthCallback()) return;
      var url = global.location.pathname || "/";
      global.history.replaceState(null, "", url);
    } catch (e) {}
  }

  // Back-compat aliases used elsewhere in this file.
  function hasAuthHash() {
    return hasAuthCallback();
  }
  function clearAuthHash() {
    clearAuthUrl();
  }

  function esc(s) {
    return String(s || "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;");
  }

  function ensureModal() {
    if (modalEl) return modalEl;
    modalEl = document.createElement("div");
    modalEl.id = "accountModal";
    modalEl.className = "acct-modal";
    modalEl.hidden = true;
    modalEl.setAttribute("role", "dialog");
    modalEl.setAttribute("aria-modal", "true");
    modalEl.setAttribute("aria-labelledby", "acctTitle");
    modalEl.innerHTML =
      '<div class="acct-backdrop" data-acct-close="1"></div>' +
      '<div class="acct-card">' +
      '  <button type="button" class="acct-x" data-acct-close="1" aria-label="Close">×</button>' +
      '  <p class="mono acct-kicker">iSpry account</p>' +
      '  <h2 id="acctTitle" tabindex="-1">Start your account</h2>' +
      '  <p class="acct-lede" id="acctLede">Not membership yet — just enough so Spry can educate you and pick up where you left off.</p>' +
      '  <form id="acctForm" novalidate>' +
      '    <div class="acct-grid">' +
      '      <label class="f acct-create-only">First name<input name="first_name" autocomplete="given-name" maxlength="60"></label>' +
      '      <label class="f acct-create-only">Last name<input name="last_name" autocomplete="family-name" maxlength="60"></label>' +
      '      <label class="f acct-span2" id="acctEmailWrap">Email<input name="email" type="email" autocomplete="email" required maxlength="120"></label>' +
      '      <label class="f acct-span2 acct-pw" id="acctPwWrap">Password<span class="acct-pw-row"><input name="password" type="password" autocomplete="new-password" minlength="8" maxlength="72" required placeholder="At least 8 characters"><button type="button" class="acct-pw-show" id="acctPwShow" aria-pressed="false">Show</button></span></label>' +
      '      <label class="f acct-create-only">Age (years)<input name="age" type="number" inputmode="numeric" min="18" max="120"></label>' +
      '      <label class="f acct-create-only">Sex at birth<select name="sex"><option value="">Select</option><option value="male">Male (M)</option><option value="female">Female (F)</option></select></label>' +
      '      <label class="f acct-span2 acct-create-only">Physically in Tennessee now?<select name="in_tennessee"><option value="">Choose</option><option value="yes">Yes</option><option value="no">No</option></select></label>' +
      '      <label class="f acct-span2 acct-otp" id="acctOtpWrap" hidden>Email code (optional)<input name="otp" inputmode="numeric" autocomplete="one-time-code" maxlength="8" placeholder="Only if your email shows a code"></label>' +
    "    </div>" +
    '    <div id="acctTurnstile" hidden></div>' +
    '    <p class="acct-err" id="acctErr" role="alert" hidden></p>' +
    '    <p class="acct-note" id="acctNote"></p>' +
    '    <div class="acct-recover" id="acctRecover" hidden>' +
    '      <button type="button" id="acctForgotPw">Forgot password?</button>' +
    '      <button type="button" id="acctForgotEmail">Forgot email?</button>' +
    "    </div>" +
    '    <div class="acct-actions">' +
    '      <button class="btn" type="submit" id="acctSubmit">Continue</button>' +
    '      <button class="btn btn-ghost" type="button" id="acctModeToggle">I already have an account</button>' +
    '      <button class="btn btn-ghost" type="button" id="acctMagic" hidden>Email me a sign-in link</button>' +
    '      <button class="btn btn-ghost" type="button" id="acctResend" hidden>Resend confirmation email</button>' +
    "    </div>" +
      "  </form>" +
      "</div>";
    document.body.appendChild(modalEl);
    modalEl.addEventListener("click", function (e) {
      if (e.target && e.target.getAttribute("data-acct-close") === "1") closeModal();
    });
    document.getElementById("acctModeToggle").addEventListener("click", function () {
      if (state.phase === "confirm_email" || state.phase === "forgot_password" || state.phase === "forgot_email" || state.phase === "reset_sent") {
        state.mode = "signin";
        state.phase = "profile";
      } else if (state.phase === "set_password") {
        // Stay on set-password until they finish or close — back goes to sign-in without clearing session.
        state.mode = "signin";
        state.phase = "profile";
      } else {
        state.mode = state.mode === "create" ? "signin" : "create";
        state.phase = "profile";
      }
      state.authPath = "password";
      showErr("");
      paintMode();
    });
    document.getElementById("acctMagic").addEventListener("click", function () {
      state.authPath = "magic";
      paintMode();
      onMagicLinkClick();
    });
    document.getElementById("acctResend").addEventListener("click", function () {
      onResend();
    });
    document.getElementById("acctForgotPw").addEventListener("click", function () {
      state.mode = "signin";
      state.phase = "forgot_password";
      state.authPath = "password";
      showErr("");
      paintMode();
      try {
        document.querySelector('#acctForm input[name="email"]').focus();
      } catch (e) {}
    });
    document.getElementById("acctForgotEmail").addEventListener("click", function () {
      state.mode = "signin";
      state.phase = "forgot_email";
      state.authPath = "password";
      showErr("");
      paintMode();
      try {
        document.querySelector('#acctForm input[name="email"]').focus();
      } catch (e) {}
    });
    document.getElementById("acctForm").addEventListener("submit", onSubmit);
    document.getElementById("acctPwShow").addEventListener("click", function () {
      var input = document.querySelector('#acctForm input[name="password"]');
      if (!input) return;
      var show = input.type === "password";
      input.type = show ? "text" : "password";
      this.textContent = show ? "Hide" : "Show";
      this.setAttribute("aria-pressed", show ? "true" : "false");
    });
    document.addEventListener("keydown", onModalKey, true);
    return modalEl;
  }

  var openerEl = null;

  function modalFocusable() {
    if (!modalEl) return [];
    var card = modalEl.querySelector(".acct-card");
    if (!card) return [];
    return Array.prototype.filter.call(
      card.querySelectorAll("a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled])"),
      function (el) {
        if (el.closest("[hidden]")) return false;
        return el.getClientRects().length > 0;
      }
    );
  }

  function onModalKey(e) {
    if (!modalEl || modalEl.hidden) return;
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      closeModal();
      return;
    }
    if (e.key !== "Tab") return;
    var items = modalFocusable();
    if (!items.length) {
      e.preventDefault();
      return;
    }
    var first = items[0];
    var last = items[items.length - 1];
    var active = document.activeElement;
    var title = document.getElementById("acctTitle");
    if (e.shiftKey) {
      if (active === first || active === title || !modalEl.contains(active)) {
        e.preventDefault();
        last.focus();
      }
    } else if (active === last) {
      e.preventDefault();
      first.focus();
    }
  }

  function restoreOpener() {
    var back = openerEl;
    openerEl = null;
    if (back && typeof back.focus === "function") {
      try { back.focus(); } catch (err) {}
    }
  }

  var state = {
    mode: "create", // create | signin
    phase: "profile", // profile | email_sent | confirm_email | forgot_password | forgot_email | reset_sent | set_password
    authPath: "password", // password | magic
    pendingResolve: null,
    pendingReject: null,
    otpEmail: "",
    recoverySession: false,
  };

  function setCreateOnlyVisible(show) {
    ensureModal();
    modalEl.querySelectorAll(".acct-create-only").forEach(function (el) {
      el.hidden = !show;
    });
  }

  var turnstileWidgets = { acct: "", spry: "" };
  var turnstileWait = { acct: null, spry: null };
  var turnstileExtend = { spry: null };
  var turnstileGen = { acct: 0, spry: 0 };
  var turnstileLoad = null;

  function turnstileOn() {
    return Boolean(cfg && cfg.turnstile_site_key);
  }

  function loadTurnstileScript() {
    if (!turnstileOn()) return Promise.resolve(false);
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

  function turnstileHost(which) {
    var id = which === "acct" ? "acctTurnstile" : "spryTurnstile";
    var el = document.getElementById(id);
    if (el) return el;
    el = document.createElement("div");
    el.id = id;
    if (which === "spry") {
      // Keep this in the page. interaction-only stays invisible until Cloudflare
      // needs a checkbox; display:none would hide that checkbox and every chat
      // attempt would time out.
      el.className = "spry-turnstile";
      el.hidden = false;
      document.body.appendChild(el);
    }
    return el;
  }

  function renderTurnstile(which) {
    return loadTurnstileScript().then(function (ok) {
      if (!ok || !global.turnstile || !turnstileOn()) return "";
      if (turnstileWidgets[which]) return turnstileWidgets[which];
      var el = turnstileHost(which);
      if (!el) return "";
      try {
        var widgetOpts = {
          sitekey: cfg.turnstile_site_key,
          appearance: which === "acct" ? "always" : "interaction-only",
          execution: which === "acct" ? "render" : "execute",
          callback: function (token) {
            var wait = turnstileWait[which];
            turnstileWait[which] = null;
            if (wait) wait(token || "");
          },
          "error-callback": function () {
            var wait = turnstileWait[which];
            turnstileWait[which] = null;
            if (wait) wait("");
          },
          "expired-callback": function () {
            var wait = turnstileWait[which];
            turnstileWait[which] = null;
            if (wait) wait("");
          },
        };
        if (which === "spry") {
          widgetOpts["before-interactive-callback"] = function () {
            if (turnstileExtend.spry) turnstileExtend.spry();
          };
        }
        turnstileWidgets[which] = global.turnstile.render(el, widgetOpts);
      } catch (e) {
        turnstileWidgets[which] = "";
      }
      return turnstileWidgets[which];
    });
  }

  function syncAcctTurnstile(show) {
    ensureModal();
    var el = document.getElementById("acctTurnstile");
    if (!el) return;
    if (!show || !turnstileOn()) {
      el.hidden = true;
      return;
    }
    el.hidden = false;
    renderTurnstile("acct");
  }

  function readTurnstile(which) {
    which = which || "spry";
    if (!turnstileOn()) return Promise.resolve("");
    return renderTurnstile(which).then(function (id) {
      if (!id || !global.turnstile) return "";
      if (which === "acct") {
        return new Promise(function (resolve) {
          var n = 0;
          var timer = setInterval(function () {
            n += 1;
            var tok = "";
            try { tok = global.turnstile.getResponse(id) || ""; } catch (e) {}
            if (tok || n > 80) {
              clearInterval(timer);
              resolve(tok);
            }
          }, 250);
        });
      }
      return new Promise(function (resolve) {
        var timer = setTimeout(giveUp, 20000);
        var settled = false;
        function finish(token) {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          turnstileExtend.spry = null;
          turnstileWait[which] = null;
          resolve(token || "");
        }
        function giveUp() {
          finish("");
        }
        turnstileExtend.spry = function () {
          clearTimeout(timer);
          timer = setTimeout(giveUp, 180000);
        };
        // reset() can fire the expired callback. Ignore that, then execute
        // so the next chat turn never reuses a token Cloudflare already spent.
        var gen = (turnstileGen[which] || 0) + 1;
        turnstileGen[which] = gen;
        turnstileWait[which] = function () {};
        try { global.turnstile.reset(id); } catch (e) {}
        gen = (turnstileGen[which] || 0) + 1;
        turnstileGen[which] = gen;
        turnstileWait[which] = function (token) {
          if (turnstileGen[which] !== gen) return;
          finish(token || "");
        };
        try {
          global.turnstile.execute(id);
        } catch (e) {
          finish("");
        }
      });
    });
  }

  async function assertHumanForCreate() {
    if (!turnstileOn()) return;
    var token = await readTurnstile("acct");
    if (!token) throw new Error("Confirm you're a person, then try again.");
    var r = await fetch("/api/bot-check", {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: JSON.stringify({ token: token }),
    });
    var j = {};
    try { j = await r.json(); } catch (e) {}
    try {
      if (turnstileWidgets.acct && global.turnstile) global.turnstile.reset(turnstileWidgets.acct);
    } catch (e) {}
    if (j && j.skipped) return;
    if (!r.ok || !j.ok) throw new Error("Couldn't confirm you're a person. Please try again.");
  }

  async function accessToken() {
    if (!sb) return "";
    try {
      var sess = await sb.auth.getSession();
      var session = sess && sess.data && sess.data.session;
      if (!session || !session.access_token) return "";
      var exp = Number(session.expires_at || 0);
      if (exp && exp * 1000 < Date.now() + 60000) {
        var next = await sb.auth.refreshSession();
        var fresh = next && next.data && next.data.session;
        if (fresh && fresh.access_token) return fresh.access_token;
      }
      return session.access_token;
    } catch (e) {
      return "";
    }
  }

  function paintMode() {
    ensureModal();
    var title = document.getElementById("acctTitle");
    var lede = document.getElementById("acctLede");
    var toggle = document.getElementById("acctModeToggle");
    var note = document.getElementById("acctNote");
    var otpWrap = document.getElementById("acctOtpWrap");
    var resend = document.getElementById("acctResend");
    var magic = document.getElementById("acctMagic");
    var submit = document.getElementById("acctSubmit");
    var recover = document.getElementById("acctRecover");
    var emailWrap = document.getElementById("acctEmailWrap");
    var pwInput = document.querySelector('#acctForm input[name="password"]');
    var createMode = state.mode === "create";
    var waitingEmail = state.phase === "email_sent" || state.phase === "confirm_email" || state.phase === "reset_sent";
    var forgotPw = state.phase === "forgot_password";
    var forgotEmail = state.phase === "forgot_email";
    var setPw = state.phase === "set_password";
    var showPassword =
      state.authPath === "password" &&
      (state.phase === "profile" || state.phase === "confirm_email" || setPw);
    setCreateOnlyVisible(createMode && state.phase === "profile");
    syncAcctTurnstile(createMode && state.phase === "profile");
    if (emailWrap) emailWrap.hidden = setPw;
    if (pwInput) {
      pwInput.autocomplete =
        setPw || (createMode && state.phase === "profile") ? "new-password" : "current-password";
      pwInput.required = (showPassword && state.phase === "profile") || setPw;
      pwInput.placeholder = setPw ? "New password (at least 8 characters)" : "At least 8 characters";
      document.getElementById("acctPwWrap").hidden = !showPassword;
    }
    if (recover) {
      recover.hidden = !(
        cfg &&
        cfg.configured &&
        state.mode === "signin" &&
        state.phase === "profile" &&
        state.authPath === "password"
      );
    }
    if (setPw) {
      title.textContent = "Choose a new password";
      lede.textContent = "Enter a new password for your iSpry account, then continue.";
      toggle.textContent = "Back to sign in";
      toggle.hidden = false;
      otpWrap.hidden = true;
      resend.hidden = true;
      magic.hidden = true;
      note.textContent = "Use at least 8 characters. After you save, you are signed in.";
      submit.textContent = "Save new password";
      return;
    }
    if (forgotPw) {
      title.textContent = "Reset your password";
      lede.textContent = "Enter the email on your account. We will send a reset link if it matches an iSpry account.";
      toggle.textContent = "Back to sign in";
      toggle.hidden = false;
      otpWrap.hidden = true;
      resend.hidden = true;
      magic.hidden = true;
      note.textContent =
        "Your sign-in is your email address (there is no separate username). Check spam if you do not see the message in a few minutes.";
      submit.textContent = "Email me a reset link";
      return;
    }
    if (forgotEmail) {
      title.textContent = "Forgot email?";
      lede.textContent =
        "iSpry has no separate username — you sign in with the email on your account. Enter an email you may have used and we will send a reminder if it matches.";
      toggle.textContent = "Back to sign in";
      toggle.hidden = false;
      otpWrap.hidden = true;
      resend.hidden = true;
      magic.hidden = true;
      note.textContent =
        "For privacy we will not say whether the email is registered. If it is, you will get a sign-in link.";
      submit.textContent = "Send reminder";
      return;
    }
    if (state.phase === "confirm_email") {
      title.textContent = "Confirm your email";
      lede.textContent = "We sent a confirmation link to finish creating your account.";
    } else if (createMode) {
      title.textContent = "Start your iSpry account";
      lede.textContent =
        "Name is for your chart. Email is your login. The password is at least 8 characters — use Show to check it. Age confirms you are 18 or older. Sex at birth is the male or female value stored on the account. If neither fits, choose Other when the visit is filed. Tennessee is required because visits are only for people physically in the state. Date of birth is asked once, when the visit is filed.";
      toggle.textContent = "I already have an account — sign in";
    } else {
      title.textContent = "Sign in to iSpry";
      lede.textContent = "Use the email and password on your account.";
      toggle.textContent = "Create an account instead";
    }
    if (waitingEmail) {
      otpWrap.hidden = state.phase === "reset_sent";
      resend.hidden = false;
      if (state.phase === "reset_sent") {
        resend.textContent = "Resend reset email";
        toggle.hidden = false;
        toggle.textContent = "Back to sign in";
        magic.hidden = true;
        note.textContent =
          "If that email has an account, a reset link is on the way. Open it on this device, then choose a new password.";
        submit.textContent = "I've opened the reset link";
      } else if (state.phase === "confirm_email") {
        resend.textContent = "Resend confirmation email";
        toggle.hidden = false;
        magic.hidden = true;
        note.textContent =
          "Open the confirmation link in your email (on this device), or enter the code if one appears. Then sign in with your password.";
        submit.textContent = "I've confirmed — sign in";
        toggle.textContent = "Back to sign in";
      } else {
        resend.textContent = "Resend sign-in email";
        toggle.hidden = true;
        magic.hidden = true;
        note.textContent =
          "Check your email for a Sign in link. Open that link on this device. If a 6-digit code appears instead, enter it below.";
        submit.textContent = "I've opened the link";
      }
    } else {
      otpWrap.hidden = true;
      resend.hidden = true;
      toggle.hidden = false;
      magic.hidden = !(cfg && cfg.configured && state.mode === "signin");
      note.textContent = cfg && cfg.configured
        ? "Your password signs you in on return visits. Chat stays in this browser; your chart is filed when you finish intake or become a member."
        : "Your account is saved in this browser for this visit. Membership payment still happens later through Stripe.";
      submit.textContent = createMode ? "Create account" : "Sign in";
    }
  }

  function showErr(msg) {
    var el = document.getElementById("acctErr");
    if (!el) return;
    if (!msg) {
      el.hidden = true;
      el.textContent = "";
      return;
    }
    el.hidden = false;
    el.textContent = msg;
  }

  function closeModal() {
    if (!modalEl) return;
    modalEl.hidden = true;
    document.body.classList.remove("acct-open");
    restoreOpener();
    if (state.pendingReject) {
      var rej = state.pendingReject;
      state.pendingResolve = null;
      state.pendingReject = null;
      rej(new Error("cancelled"));
    }
  }

  function openModal(opts) {
    ensureModal();
    state.mode = (opts && opts.mode) || (profile ? "signin" : "create");
    state.phase = "profile";
    state.authPath = "password";
    state.otpEmail = "";
    showErr("");
    paintMode();
    var form = document.getElementById("acctForm");
    if (form) form.reset();
    if (profile && state.mode === "signin") {
      form.email.value = profile.email || "";
    }
    if (opts && opts.prefill) {
      if (opts.prefill.first_name) form.first_name.value = opts.prefill.first_name;
      if (opts.prefill.last_name) form.last_name.value = opts.prefill.last_name;
      if (opts.prefill.email) form.email.value = opts.prefill.email;
      if (opts.prefill.age) form.age.value = opts.prefill.age;
      if (opts.prefill.sex) form.sex.value = opts.prefill.sex;
      if (opts.prefill.in_tennessee) form.in_tennessee.value = opts.prefill.in_tennessee ? "yes" : "no";
    }
    paintMode();
    openerEl = document.activeElement;
    modalEl.hidden = false;
    document.body.classList.add("acct-open");
    trackAcct("account_open", { mode: state.mode === "signin" ? "signin" : "create" });
    try { document.getElementById("acctTitle").focus(); } catch (e) {}
  }

  function readForm() {
    var form = document.getElementById("acctForm");
    var first = String(form.first_name.value || "").trim().slice(0, 60);
    var last = String(form.last_name.value || "").trim().slice(0, 60);
    var email = String(form.email.value || "").trim().toLowerCase().slice(0, 120);
    var age = parseInt(String(form.age.value || "").trim(), 10);
    var sex = String(form.sex.value || "").trim();
    var loc = String(form.in_tennessee.value || "").trim();
    var otp = String(form.otp.value || "").trim();
    var password = String(form.password.value || "");
    return {
      first_name: first,
      last_name: last,
      email: email,
      age: age,
      sex: sex,
      loc: loc,
      otp: otp,
      password: password,
    };
  }

  function validatePassword(v, forCreate) {
    if (!v.password || v.password.length < 8) return "Choose a password with at least 8 characters.";
    if (v.password.length > 72) return "Password must be 72 characters or fewer.";
    return null;
  }

  function validateProfile(v, signinLite) {
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) return "Enter a valid email.";
    if (signinLite && state.phase === "profile") return null;
    if (!v.first_name || !v.last_name) return "Enter your first and last name.";
    if (!(v.age >= 18 && v.age <= 120)) {
      return v.age > 120 ? "Enter an age from 18 to 120." : "iSpry is for adults 18 and older.";
    }
    if (v.sex !== "male" && v.sex !== "female") return "Choose M or FM.";
    if (v.loc !== "yes" && v.loc !== "no") return "Tell us if you are in Tennessee right now.";
    if (v.loc === "no") return "iSpry care is for patients physically in Tennessee.";
    return null;
  }

  async function upsertProfileRow(userId, v) {
    if (!sb) return;
    var row = {
      id: userId,
      email: v.email,
      first_name: v.first_name,
      last_name: v.last_name,
      age: v.age,
      sex: v.sex,
      in_tennessee: v.loc === "yes" || v.in_tennessee === true,
    };
    var r = await sb.from("ispry_profiles").upsert(row, { onConflict: "id" });
    if (r.error) throw new Error(r.error.message || "Could not save profile.");
  }

  async function fetchProfileRow(userId) {
    if (!sb) return null;
    var r = await sb.from("ispry_profiles").select("*").eq("id", userId).maybeSingle();
    if (r.error || !r.data) return null;
    return {
      id: r.data.id,
      email: r.data.email,
      first_name: r.data.first_name,
      last_name: r.data.last_name,
      age: r.data.age,
      sex: r.data.sex,
      in_tennessee: !!r.data.in_tennessee,
      source: "supabase",
    };
  }

  // Supabase returns distinct errors for unknown emails when create is off.
  // Treat those as success so recovery flows do not leak account existence.
  function isAuthEnumerationError(msg) {
    return /signups?\s+not\s+allowed|otp.*not\s+allowed|user\s+not\s+found|email\s+not\s+found|for\s+security\s+purposes/i.test(
      String(msg || ""),
    );
  }

  async function sendMagicLink(email) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.signInWithOtp({
      email: email,
      options: {
        shouldCreateUser: false,
        emailRedirectTo: redirectTo(),
      },
    });
    if (r.error) {
      if (isAuthEnumerationError(r.error.message)) return;
      throw new Error(r.error.message || "Could not send sign-in email.");
    }
  }

  async function sendPasswordReset(email) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.resetPasswordForEmail(email, {
      redirectTo: redirectTo(),
    });
    if (r.error) {
      if (isAuthEnumerationError(r.error.message)) return;
      throw new Error(r.error.message || "Could not send password reset email.");
    }
  }

  async function updatePassword(password) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.updateUser({ password: password });
    if (r.error) throw new Error(r.error.message || "Could not update password.");
    return r.data && r.data.user;
  }

  function enterSetPassword() {
    state.mode = "signin";
    state.phase = "set_password";
    state.authPath = "password";
    state.recoverySession = true;
    ensureModal();
    showErr("");
    paintMode();
    modalEl.hidden = false;
    document.body.classList.add("acct-open");
    try {
      document.querySelector('#acctForm input[name="password"]').focus();
    } catch (e) {}
  }

  async function resendSignupEmail(email) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.resend({
      type: "signup",
      email: email,
      options: {
        emailRedirectTo: redirectTo(),
      },
    });
    if (r.error) throw new Error(r.error.message || "Could not resend confirmation email.");
  }

  async function verifyOtp(email, token, kind) {
    if (!sb) throw new Error("Auth is not ready.");
    var types = kind === "signup" ? ["signup", "email"] : ["email", "signup"];
    var lastErr = null;
    for (var i = 0; i < types.length; i++) {
      var r = await sb.auth.verifyOtp({ email: email, token: token, type: types[i] });
      if (!r.error) return r.data && r.data.user;
      lastErr = r.error;
    }
    throw new Error((lastErr && lastErr.message) || "Invalid or expired code.");
  }

  async function signUpWithPassword(v) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.signUp({
      email: v.email,
      password: v.password,
      options: {
        emailRedirectTo: redirectTo(),
        data: {
          first_name: v.first_name,
          last_name: v.last_name,
          age: v.age,
          sex: v.sex,
          in_tennessee: v.loc === "yes",
        },
      },
    });
    if (r.error) throw new Error(r.error.message || "Could not create account.");
    var data = r.data || {};
    // Supabase returns a user with empty identities when the email is already registered
    // (enumeration protection) — treat that as "sign in instead."
    if (data.user && Array.isArray(data.user.identities) && data.user.identities.length === 0) {
      throw new Error("An account with that email already exists. Sign in instead.");
    }
    return data;
  }

  async function signInWithPassword(email, password) {
    if (!sb) throw new Error("Auth is not ready.");
    var r = await sb.auth.signInWithPassword({ email: email, password: password });
    if (r.error) throw new Error(r.error.message || "Email or password is incorrect.");
    return r.data && r.data.user;
  }

  async function onMagicLinkClick() {
    showErr("");
    var v = readForm();
    var e1 = validateProfile(v, true);
    if (e1) {
      showErr(e1);
      state.authPath = "password";
      paintMode();
      return;
    }
    if (!(sb && cfg && cfg.configured)) {
      showErr("Email link sign-in is not available right now. Use your password, or create an account.");
      state.authPath = "password";
      paintMode();
      return;
    }
    var btn = document.getElementById("acctMagic");
    if (btn) btn.disabled = true;
    try {
      stashPendingFromForm(v, "signin");
      await sendMagicLink(v.email);
      state.phase = "email_sent";
      state.otpEmail = v.email;
      paintMode();
    } catch (ex) {
      state.authPath = "password";
      showErr(ex.message || "Could not send sign-in email.");
      paintMode();
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  function finishLocal(v) {
    var p = {
      email: v.email,
      first_name: v.first_name,
      last_name: v.last_name,
      age: v.age,
      sex: v.sex,
      in_tennessee: true,
      source: "local",
    };
    saveLocal(p);
    return p;
  }

  function stashPendingFromForm(v, mode) {
    setPendingProfile({
      mode: mode || state.mode,
      email: v.email,
      first_name: v.first_name,
      last_name: v.last_name,
      age: v.age,
      sex: v.sex,
      loc: v.loc,
      in_tennessee: v.loc === "yes",
      sent_at: Date.now(),
    });
  }

  async function completeWithUser(user) {
    if (!user) throw new Error("Sign-in did not finish. Open the link from your email again.");
    var pending = getPendingProfile();
    var meta = (user.user_metadata && typeof user.user_metadata === "object") ? user.user_metadata : {};
    var existing = await fetchProfileRow(user.id);
    if (existing && (!pending || pending.mode === "signin")) {
      saveLocal(existing);
      setPendingProfile(null);
      return existing;
    }
    var v = null;
    if (pending && pending.first_name && pending.last_name) {
      v = {
        email: pending.email || (user.email || ""),
        first_name: pending.first_name,
        last_name: pending.last_name,
        age: pending.age,
        sex: pending.sex,
        loc: pending.loc || (pending.in_tennessee ? "yes" : "no"),
      };
    } else if (meta.first_name && meta.last_name) {
      // Confirmation link may open without sessionStorage (new tab/device) —
      // recover profile fields stashed on signup in user_metadata.
      var metaTn = meta.in_tennessee === true || meta.in_tennessee === "yes" || meta.in_tennessee === "true";
      v = {
        email: (pending && pending.email) || user.email || "",
        first_name: meta.first_name,
        last_name: meta.last_name,
        age: pending && pending.age != null ? pending.age : parseInt(meta.age, 10),
        sex: (pending && pending.sex) || meta.sex,
        loc:
          (pending && (pending.loc || (pending.in_tennessee ? "yes" : ""))) ||
          (metaTn ? "yes" : meta.in_tennessee === false || meta.in_tennessee === "no" ? "no" : ""),
      };
    }
    if (v) {
      var err = validateProfile(v, false);
      if (err) throw new Error(err);
      await upsertProfileRow(user.id, v);
      saveLocal({
        id: user.id,
        email: v.email,
        first_name: v.first_name,
        last_name: v.last_name,
        age: v.age,
        sex: v.sex,
        in_tennessee: true,
        source: "supabase",
      });
      setPendingProfile(null);
      return profile;
    }
    if (existing) {
      saveLocal(existing);
      setPendingProfile(null);
      return existing;
    }
    throw new Error("Signed in, but your profile is incomplete. Create your account again.");
  }

  async function tryFinishFromSession() {
    if (!sb) return false;
    var sess = await sb.auth.getSession();
    var user = sess && sess.data && sess.data.session && sess.data.session.user;
    if (!user) return false;
    await completeWithUser(user);
    clearAuthHash();
    if (state.pendingResolve) resolveOk();
    else notify();
    return true;
  }

  async function onResend() {
    showErr("");
    var btn = document.getElementById("acctResend");
    if (btn) btn.disabled = true;
    try {
      var email = state.otpEmail || (readForm().email || "");
      if (!email) throw new Error("Enter your email first.");
      var note = document.getElementById("acctNote");
      if (state.phase === "confirm_email") {
        await resendSignupEmail(email);
        if (note) {
          note.textContent =
            "Another confirmation email is on the way. Open the newest link, or enter the code if one appears.";
        }
      } else if (state.phase === "reset_sent" || state.phase === "forgot_password") {
        await sendPasswordReset(email);
        if (note) {
          note.textContent =
            "Another reset email is on the way (if that address has an account). Open the newest link on this device.";
        }
      } else if (state.phase === "forgot_email") {
        await sendMagicLink(email);
        if (note) note.textContent = "Another reminder is on the way if that email matches an account.";
      } else {
        await sendMagicLink(email);
        if (note) note.textContent = "Another sign-in email is on the way. Open the newest Sign in link.";
      }
    } catch (ex) {
      showErr(ex.message || "Could not resend email.");
    } finally {
      if (btn) btn.disabled = false;
    }
  }

  async function finishAfterAuth(user, v, mode) {
    // Prefer a full form snapshot; do not wipe a good pending profile with empty
    // create-only fields that are hidden on the confirm step.
    if (v && v.first_name && v.last_name && v.age >= 18) {
      stashPendingFromForm(v, mode || state.mode);
    } else if (v && v.email) {
      var pending = getPendingProfile() || {};
      setPendingProfile({
        mode: mode || pending.mode || state.mode,
        email: v.email,
        first_name: pending.first_name || "",
        last_name: pending.last_name || "",
        age: pending.age,
        sex: pending.sex || "",
        loc: pending.loc || (pending.in_tennessee ? "yes" : ""),
        in_tennessee: !!pending.in_tennessee || pending.loc === "yes",
        sent_at: pending.sent_at || Date.now(),
      });
    }
    await completeWithUser(user);
    resolveOk();
  }

  async function onSubmit(e) {
    e.preventDefault();
    showErr("");
    var v = readForm();
    var btn = document.getElementById("acctSubmit");
    btn.disabled = true;
    try {
      if (state.phase === "set_password") {
        if (!(sb && cfg && cfg.configured)) throw new Error("Password reset is not available right now.");
        var setErr = validatePassword(v, true);
        if (setErr) throw new Error(setErr);
        var updated = await updatePassword(v.password);
        state.recoverySession = false;
        await finishAfterAuth(updated, v, "signin");
        return;
      }

      if (state.phase === "forgot_password") {
        if (!(sb && cfg && cfg.configured)) throw new Error("Password reset is not available right now.");
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) throw new Error("Enter a valid email.");
        state.otpEmail = v.email;
        await sendPasswordReset(v.email);
        state.phase = "reset_sent";
        paintMode();
        return;
      }

      if (state.phase === "forgot_email") {
        if (!(sb && cfg && cfg.configured)) throw new Error("Email reminder is not available right now.");
        if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(v.email)) throw new Error("Enter a valid email to try.");
        state.otpEmail = v.email;
        // Enumeration-safe: same path as magic link; no create.
        stashPendingFromForm(v, "signin");
        await sendMagicLink(v.email);
        state.phase = "email_sent";
        paintMode();
        var note = document.getElementById("acctNote");
        if (note) {
          note.textContent =
            "If that email matches an iSpry account, a sign-in link is on the way. Open it on this device.";
        }
        return;
      }

      if (state.phase === "reset_sent") {
        if (isRecoveryCallback() || state.recoverySession) {
          enterSetPassword();
          return;
        }
        if (await tryFinishFromSession()) {
          // Session may already be recovery — prefer set-password if still tagged.
          if (isRecoveryCallback() || state.recoverySession) {
            enterSetPassword();
            return;
          }
          return;
        }
        throw new Error(
          "Still waiting — open the password reset link in your email on this device, then choose a new password.",
        );
      }

      if (state.phase === "confirm_email") {
        var confirmEmail = state.otpEmail || v.email;
        if (v.otp) {
          if (!/^\d{6,8}$/.test(v.otp)) {
            throw new Error("Enter the code from your confirmation email, or leave it blank and open the link.");
          }
          var confirmedUser = await verifyOtp(confirmEmail, v.otp, "signup");
          await finishAfterAuth(confirmedUser, v, "create");
          return;
        }
        if (await tryFinishFromSession()) return;
        if (!confirmEmail) throw new Error("Enter the email you used to create the account.");
        var pwConfirmErr = validatePassword(v, false);
        if (pwConfirmErr) throw new Error(pwConfirmErr);
        try {
          var signedAfterConfirm = await signInWithPassword(confirmEmail, v.password);
          await finishAfterAuth(signedAfterConfirm, v, "create");
          return;
        } catch (signErr) {
          var signMsg = String((signErr && signErr.message) || "");
          if (/confirm|verif|not confirmed|email not confirmed/i.test(signMsg)) {
            throw new Error(
              "Email is not confirmed yet. Open the confirmation link in your email (or enter the code), then try again.",
            );
          }
          throw signErr;
        }
      }

      if (state.phase === "email_sent") {
        // Optional numeric code path (only if the project's email template includes {{ .Token }}).
        if (v.otp) {
          if (!/^\d{6,8}$/.test(v.otp)) throw new Error("Enter the code from your email, or leave it blank and open the Sign in link.");
          var otpUser = await verifyOtp(state.otpEmail || v.email, v.otp, "email");
          await completeWithUser(otpUser);
          resolveOk();
          return;
        }
        var finished = await tryFinishFromSession();
        if (finished) return;
        throw new Error(
          "Still waiting — open the Sign in link in your email (on this device). The link should return you to this site, not localhost.",
        );
      }

      if (state.mode === "signin") {
        var e1 = validateProfile(v, true);
        if (e1) throw new Error(e1);
        if (sb && cfg && cfg.configured) {
          var pwErr = validatePassword(v, false);
          if (pwErr) throw new Error(pwErr);
          stashPendingFromForm(v, "signin");
          var signedIn = await signInWithPassword(v.email, v.password);
          await completeWithUser(signedIn);
          resolveOk();
          return;
        }
        var cached = loadLocal();
        if (!cached || cached.email !== v.email) {
          throw new Error("No account on this device for that email. Create an account instead.");
        }
        // Local fallback cannot verify passwords; email match on this device is enough.
        saveLocal(cached);
        resolveOk();
        return;
      }

      // create
      var e2 = validateProfile(v, false);
      if (e2) throw new Error(e2);
      var pwCreateErr = validatePassword(v, true);
      if (pwCreateErr) throw new Error(pwCreateErr);
      if (sb && cfg && cfg.configured) {
        try {
          await assertHumanForCreate();
          stashPendingFromForm(v, "create");
          var signed = await signUpWithPassword(v);
          var user = signed.user;
          trackAcct("account_created", {});
          if (signed.session && user) {
            await upsertProfileRow(user.id, v);
            saveLocal({
              id: user.id,
              email: v.email,
              first_name: v.first_name,
              last_name: v.last_name,
              age: v.age,
              sex: v.sex,
              in_tennessee: true,
              source: "supabase",
            });
            setPendingProfile(null);
            resolveOk();
            return;
          }
          // Email confirmation required before a session exists.
          state.phase = "confirm_email";
          state.otpEmail = v.email;
          paintMode();
          return;
        } catch (authErr) {
          var msg = String((authErr && authErr.message) || "");
          if (/already exists|sign in instead/i.test(msg)) {
            state.mode = "signin";
            state.phase = "profile";
            state.authPath = "password";
            paintMode();
            showErr(msg);
            return;
          }
          // Surface real account errors; only fall back when auth itself is unreachable.
          if (/already|registered|exists|invalid|weak|password|credentials|rate|confirm/i.test(msg)) {
            throw authErr;
          }
          finishLocal(v);
          trackAcct("account_created", {});
          resolveOk();
          return;
        }
      }
      finishLocal(v);
      trackAcct("account_created", {});
      resolveOk();
    } catch (ex) {
      showErr(ex.message || "Something went wrong.");
    } finally {
      btn.disabled = false;
    }
  }

  function resolveOk() {
    if (modalEl) {
      modalEl.hidden = true;
      document.body.classList.remove("acct-open");
    }
    restoreOpener();
    var res = state.pendingResolve;
    state.pendingResolve = null;
    state.pendingReject = null;
    state.phase = "profile";
    notify();
    if (res) res(profile);
  }

  function notify() {
    onReady.forEach(function (fn) {
      try {
        fn(profile);
      } catch (e) {}
    });
    try {
      document.dispatchEvent(new CustomEvent("ispry:account", { detail: profile }));
    } catch (e) {}
  }

  function openAccountGate(opts) {
    return new Promise(function (resolve, reject) {
      state.pendingResolve = resolve;
      state.pendingReject = reject;
      openModal(opts || {});
    });
  }

  function requireAccount(opts) {
    opts = opts || {};
    var localOk = profile && profile.in_tennessee && profile.age >= 18;
    // No Supabase client: the browser-local profile is the only account we have.
    if (localOk && !sb) return Promise.resolve(profile);
    // A saved profile is not a session. Ask them to sign in again.
    if (localOk && sb) {
      return accessToken().then(function (token) {
        if (token) return profile;
        return openAccountGate(Object.assign({ mode: "signin" }, opts));
      });
    }
    return openAccountGate(opts);
  }

  function bindAuthListener() {
    if (!sb || authListenerBound) return;
    authListenerBound = true;
    try {
      sb.auth.onAuthStateChange(function (event, session) {
        if (event !== "SIGNED_IN" && event !== "PASSWORD_RECOVERY" && event !== "INITIAL_SESSION") return;
        if (!session || !session.user) return;
        if (event === "PASSWORD_RECOVERY" || isRecoveryCallback() || state.phase === "set_password") {
          clearAuthUrl();
          enterSetPassword();
          return;
        }
        if (state.phase === "set_password" || state.recoverySession) return;
        completeWithUser(session.user)
          .then(function () {
            clearAuthHash();
            if (state.pendingResolve) resolveOk();
            else notify();
          })
          .catch(function () { /* wait for form / retry */ });
      });
    } catch (e) {}
  }

  async function init() {
    profile = loadLocal();
    ensureModal();
    try {
      var r = await fetch("/api/auth-config", { headers: { Accept: "application/json" } });
      cfg = r.ok ? await r.json() : null;
    } catch (e) {
      cfg = null;
    }
    var createClient =
      (global.supabase && global.supabase.createClient) ||
      (global.supabase && global.supabase.default && global.supabase.default.createClient) ||
      global.createClient;
    if (cfg && cfg.configured && typeof createClient === "function") {
      try {
        sb = createClient(cfg.supabase_url, cfg.anon_key, {
          auth: {
            persistSession: true,
            autoRefreshToken: true,
            detectSessionInUrl: true,
            // Email confirm / magic-link redirects use #access_token= (implicit).
            // PKCE would leave those tokens unused and clearAuthUrl would wipe them.
            flowType: "implicit",
          },
        });
        bindAuthListener();
        var callbackErr = authErrorFromUrl();
        if (callbackErr) {
          clearAuthUrl();
          var pendingCb = getPendingProfile();
          var createPending = pendingCb && pendingCb.mode === "create";
          openModal({ mode: createPending ? "create" : "signin" });
          if (createPending) {
            state.phase = "confirm_email";
            state.otpEmail = pendingCb.email || "";
            paintMode();
          }
          showErr(callbackErr);
        }
        // Confirmation / magic-link / password-recovery return: #access_token= (and optionally ?code=).
        var authed = false;
        if (isRecoveryCallback()) {
          // Establish session from URL tokens, then force set-password (do not skip to chat).
          await sb.auth.getSession();
          clearAuthUrl();
          enterSetPassword();
          authed = true;
        } else if (hasAuthCallback() || getPendingProfile()) {
          authed = await tryFinishFromSession();
          // Only strip tokens after a session is established (or they were errors).
          if (authed || callbackErr) clearAuthUrl();
        } else {
          var sess = await sb.auth.getSession();
          var user = sess && sess.data && sess.data.session && sess.data.session.user;
          if (user) {
            authed = true;
            var row = await fetchProfileRow(user.id);
            if (row) saveLocal(row);
            else authed = await tryFinishFromSession();
          }
        }
        // A leftover browser profile is not a signed-in patient. Without a session,
        // Sign out and a first name must not stay on screen.
        if (!authed && state.phase !== "set_password") clearLocal();
      } catch (e) {
        sb = null;
      }
    }
    notify();
    // Warm the invisible Spry widget so the first message is not also the
    // first time the challenge script loads.
    if (turnstileOn()) renderTurnstile("spry");
    return profile;
  }

  function resetTurnstile(which) {
    which = which || "spry";
    var id = turnstileWidgets[which];
    turnstileGen[which] = (turnstileGen[which] || 0) + 1;
    turnstileWait[which] = null;
    if (id && global.turnstile) {
      try { global.turnstile.reset(id); } catch (e) {}
    }
  }

  function signOut() {
    clearLocal();
    setPendingProfile(null);
    // The intake transcript is clinical. It must not survive sign-out in this tab.
    try { sessionStorage.removeItem("ispry_chat_v1"); } catch (e) {}
    if (sb) {
      try {
        sb.auth.signOut();
      } catch (e) {}
    }
    notify();
  }

  function visitBasicsLine() {
    if (!profile) return "";
    var sexLabel = profile.sex === "female" ? "Female (F)" : "Male (M)";
    return (
      "Visit basics — Age: " +
      profile.age +
      ". Sex: " +
      sexLabel +
      ". In Tennessee now: Yes."
    );
  }

  global.IspryAccount = {
    init: init,
    get: function () {
      return profile;
    },
    require: requireAccount,
    open: openModal,
    close: closeModal,
    signOut: signOut,
    // True only with a live Supabase client (a browser-local fallback profile is not a session).
    hasSession: function () {
      return Boolean(sb && profile);
    },
    onChange: function (fn) {
      onReady.push(fn);
    },
    visitBasicsLine: visitBasicsLine,
    accessToken: accessToken,
    turnstileEnabled: turnstileOn,
    turnstileToken: function () { return readTurnstile("spry"); },
    turnstileReset: resetTurnstile,
    getPendingPathway: getPendingPathway,
    setPendingPathway: setPendingPathway,
    esc: esc,
  };
})(window);
