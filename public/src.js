// Tracked links: https://ispry.ai/?src=tiktok remembers "tiktok" in this browser
// for 30 days and counts how far the visitor gets (visit, chat, signup, intake,
// checkout, paid). Only the source name and the stage are sent; nothing else.
(function (global) {
  "use strict";
  var KEY = "ispry_src";
  var SENT = "ispry_src_sent";
  var TTL = 30 * 24 * 60 * 60 * 1000;
  var STAGE_FOR = {
    chat_start: "chat",
    account_created: "signup",
    handoff_ok: "intake",
    checkout_click: "checkout",
    paid_return: "paid",
  };

  function clean(v) {
    return String(v || "").toLowerCase().replace(/[^a-z0-9-]/g, "").slice(0, 24);
  }

  function store() {
    try { return global.localStorage; } catch (e) { return null; }
  }

  function current() {
    var ls = store();
    if (!ls) return "";
    try {
      var v = JSON.parse(ls.getItem(KEY) || "null");
      if (v && v.s && Date.now() - Number(v.t) < TTL) return clean(v.s);
    } catch (e) { /* bad JSON */ }
    return "";
  }

  function today() {
    var d = new Date();
    return d.getFullYear() + "-" + (d.getMonth() + 1) + "-" + d.getDate();
  }

  function send(source, stage) {
    var ls = store();
    var mark = source + ":" + stage + ":" + today();
    if (ls) {
      try {
        var sent = JSON.parse(ls.getItem(SENT) || "[]");
        if (!Array.isArray(sent)) sent = [];
        if (sent.indexOf(mark) !== -1) return;
        sent.push(mark);
        ls.setItem(SENT, JSON.stringify(sent.slice(-40)));
      } catch (e) { /* storage blocked: still send once */ }
    }
    try {
      fetch("/api/track", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ source: source, stage: stage }),
        keepalive: true,
        credentials: "omit",
      }).catch(function () {});
    } catch (e) { /* old browser */ }
  }

  function track(eventName) {
    var stage = STAGE_FOR[eventName];
    var source = current();
    if (stage && source) send(source, stage);
  }

  var params;
  try { params = new URLSearchParams(global.location.search); } catch (e) { params = null; }
  var incoming = params ? clean(params.get("src") || params.get("utm_source")) : "";
  if (incoming) {
    var ls = store();
    if (ls) { try { ls.setItem(KEY, JSON.stringify({ s: incoming, t: Date.now() })); } catch (e) {} }
    send(incoming, "visit");
  }

  var queued = global.ispryq || [];
  global.ispryTrack = track;
  global.ispryq = { push: track };
  for (var i = 0; i < queued.length; i++) track(queued[i]);
})(window);
