// Homepage stage: the desk clock, the room under the pointer, the step path.
// No network calls. No patient information.

(function () {
  var reduce = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  var fine = window.matchMedia("(pointer: fine)").matches;

  // The prelaunch waitlist build marks the desk data-clock="off": no "Open" before care opens.
  var desk = document.getElementById("deskNow");
  if (desk && desk.getAttribute("data-clock") !== "off") {
    var fmt = new Intl.DateTimeFormat("en-US", {
      timeZone: "America/Chicago",
      hour: "numeric",
      minute: "2-digit",
    });
    function tickClock() {
      var label = "Open · " + fmt.format(new Date()) + " CT";
      desk.textContent = label;
      desk.dateTime = new Date().toISOString();
      desk.classList.add("is-live");
    }
    tickClock();
    setInterval(tickClock, 30000);
  }

  var room = document.querySelector(".hero-bg");
  if (room && fine && !reduce) {
    var stage = room.parentElement;
    stage.addEventListener("pointermove", function (e) {
      var r = stage.getBoundingClientRect();
      if (!r.width || !r.height) return;
      var x = ((e.clientX - r.left) / r.width) * 100;
      var y = ((e.clientY - r.top) / r.height) * 100;
      room.style.setProperty("--sx", Math.max(8, Math.min(92, x)).toFixed(1) + "%");
      room.style.setProperty("--sy", Math.max(8, Math.min(88, y)).toFixed(1) + "%");
    }, { passive: true });
  }

  var steps = document.querySelector(".steps");
  if (steps && !reduce) {
    var items = Array.prototype.slice.call(steps.querySelectorAll(".step"));
    if (items.length) {
      steps.classList.add("stage-path");
      var frame = 0;
      function paintPath() {
        frame = 0;
        var top = steps.getBoundingClientRect().top;
        var span = window.innerHeight * 0.55 + steps.offsetHeight * 0.35;
        var p = (window.innerHeight * 0.72 - top) / span;
        if (p < 0) p = 0;
        if (p > 1) p = 1;
        steps.style.setProperty("--path", (p * 100).toFixed(1) + "%");
        items.forEach(function (el, i) {
          el.classList.toggle("is-on", p >= (i + 0.2) / items.length);
        });
      }
      window.addEventListener("scroll", function () {
        if (frame) return;
        frame = requestAnimationFrame(paintPath);
      }, { passive: true });
      paintPath();
    }
  }

  document.addEventListener("keydown", function (e) {
    if (e.key !== "/" || e.metaKey || e.ctrlKey || e.altKey) return;
    var tag = (e.target && e.target.tagName) || "";
    if (tag === "INPUT" || tag === "TEXTAREA" || tag === "SELECT" || (e.target && e.target.isContentEditable)) return;
    // Leave focus inside an open dialog (sign-in sets body.acct-open).
    if (document.body.classList.contains("acct-open") || document.querySelector("dialog[open], [aria-modal=\"true\"]:not([hidden])")) return;
    var box = document.getElementById("qIdle");
    if (!box || box.closest(".hide")) box = document.getElementById("q");
    if (!box) return;
    e.preventDefault();
    box.focus();
  });
})();
