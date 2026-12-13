// Free site: mobile menu and section reveal (plus a waitlist form if a page has one).
// Sends email and city only. No health information is asked for or sent.
(function () {
  var navToggle = document.getElementById("navToggle");
  var siteNav = document.getElementById("site-nav");
  function setNavOpen(open) {
    if (!navToggle || !siteNav) return;
    siteNav.classList.toggle("open", open);
    navToggle.setAttribute("aria-expanded", open ? "true" : "false");
  }
  if (navToggle && siteNav) {
    navToggle.addEventListener("click", function () { setNavOpen(!siteNav.classList.contains("open")); });
    siteNav.addEventListener("click", function (e) { if (e.target.closest("a")) setNavOpen(false); });
    document.addEventListener("keydown", function (e) { if (e.key === "Escape") setNavOpen(false); });
  }

  var nodes = document.querySelectorAll(".reveal");
  var reduce = window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (nodes.length && (reduce || !("IntersectionObserver" in window))) {
    nodes.forEach(function (n) { n.classList.add("in"); });
  } else if (nodes.length) {
    var io = new IntersectionObserver(function (entries) {
      entries.forEach(function (en) {
        if (!en.isIntersecting) return;
        en.target.classList.add("in");
        io.unobserve(en.target);
      });
    }, { rootMargin: "0px 0px -8% 0px", threshold: 0.12 });
    nodes.forEach(function (n) { io.observe(n); });
  }

  var form = document.getElementById("waitlistForm");
  if (!form) return;
  var btn = document.getElementById("waitlistBtn");
  var msg = document.getElementById("waitlistMsg");
  function show(kind, text) { msg.className = "form-msg " + kind; msg.textContent = text; }
  function source() {
    try { var s = JSON.parse(localStorage.getItem("ispry_src") || "null"); return s && s.s ? String(s.s) : ""; } catch (e) { return ""; }
  }
  form.addEventListener("submit", function (e) {
    e.preventDefault();
    var d = {};
    new FormData(form).forEach(function (v, k) { d[k] = String(v).trim(); });
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(d.email || "")) { show("err", "Please enter a valid email."); return; }
    d.source = source();
    btn.disabled = true;
    btn.textContent = "Joining…";
    fetch("/api/waitlist", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(d) })
      .then(function (r) { return r.json().catch(function () { return {}; }).then(function (j) { return { ok: r.ok, j: j }; }); })
      .then(function (res) {
        if (res.ok && res.j && res.j.ok) {
          form.reset();
          show("ok", "You're on the list. We'll email you when iSpry opens in January 2027.");
          try { (window.ispryq = window.ispryq || []).push("account_created"); } catch (err) {}
        } else {
          show("err", (res.j && res.j.error) ? String(res.j.error) : "Something went wrong. Please call or text (731) 415-0724.");
        }
      })
      .catch(function () { show("err", "Something went wrong. Please call or text (731) 415-0724."); })
      .then(function () { btn.disabled = false; btn.textContent = "Join the waitlist"; });
  });
})();
