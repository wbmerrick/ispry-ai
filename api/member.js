// iSpry.ai — signed-in member home (public/member.html).
// GET  -> membership status (Stripe), visits used this month (Akute), and patient links.
// POST -> a non-urgent request (refill / follow-up / question) filed as an Akute TASK.
//
// The caller proves who they are with their Supabase session token. The verified,
// confirmed email is the only key used to look anything up — the browser never
// supplies an email, a patient id, or a Stripe id.
// Request text goes only to Akute (covered by its BAA). The physician heads-up
// email carries no identifiers and no clinical detail. Refill, follow-up, and
// question tasks are a member benefit: the server allows them only when the
// Stripe-backed membership is active or trialing.

import { clientIp, originAllowed, rateLimit } from "./_lib/guard.js";
import { sessionUser } from "./_lib/session.js";
import { akuteConfigured, createTask, findPatientByEmail, visitsThisMonth } from "./_lib/akute.js";
import { notifyPhysician } from "./_lib/notify.js";
import { physicianStoreFailureText, recordCoveredVisit, reviewChartLine } from "./_lib/refund.js";
import { noteMemberRequest } from "./_lib/care-flow.js";
import { displayMembership, memberBenefitDenial, resolveMembership, summarizeSubscriptions } from "./_lib/membership.js";
import { verifyTurnstile } from "./_lib/turnstile.js";
import { followupDays, loadVisitQuestion, visitQuestionDecision } from "./_lib/visit-question.js";
import { refillPrefFor, setRefillOptIn } from "./_lib/refill-reminder.js";
import { checkoutUrl, portalUrl, publicVisitUrl, visitCheckoutMode } from "./checkout.js";
import { bookingFollowUrl, formsFollowUrl, FORMS_BUNDLES } from "./handoff.js";

const CAP = Number(process.env.VISIT_CAP || 3);
export const AKUTE_PORTAL_URL = "https://portal.akutehealth.com/login";

export const REQUEST_KINDS = {
  refill: "Refill request",
  followup: "Follow-up on a recent visit",
  question: "Question for the physician",
};

/**
 * Monthly check-in (weight and GLP-1 progress). A member benefit that files an Akute
 * task and does not count as one of the monthly visits. Fixed lists only, so the
 * chart text is predictable; the free-text note is the one patient-written field.
 */
export const CHECKIN_MEDS = Object.freeze({
  none: "Not taking a GLP-1",
  wegovy: "Wegovy (semaglutide) injection",
  wegovy_pill: "Wegovy (semaglutide) tablet",
  zepbound: "Zepbound (tirzepatide)",
  foundayo: "Foundayo (orforglipron)",
  ozempic: "Ozempic (semaglutide)",
  mounjaro: "Mounjaro (tirzepatide)",
  other: "Other GLP-1",
});
export const CHECKIN_MISSED = Object.freeze({
  none: "No missed doses",
  one: "Missed 1 dose",
  two_plus: "Missed 2 or more doses",
  stopped: "Stopped taking it",
  na: "Not applicable",
});
export const CHECKIN_SIDE_EFFECTS = Object.freeze({
  nausea: "Nausea",
  vomiting: "Vomiting",
  diarrhea: "Diarrhea",
  constipation: "Constipation",
  reflux: "Heartburn or reflux",
  fatigue: "Tired or low energy",
  low_appetite: "Hard to eat enough",
  injection_site: "Injection-site reaction",
  hair_shedding: "Hair shedding",
});
/** Warning signs that should not wait for routine review. Any one marks the task urgent. */
export const CHECKIN_WARNINGS = Object.freeze({
  belly_back: "Severe belly pain, may spread to the back",
  vomit_fluids: "Vomiting and can't keep fluids down",
  ruq_fever: "Right upper belly pain with fever or yellow skin or eyes",
  low_sugar: "Shaky, sweaty, or confused (possible low blood sugar)",
  neck: "New lump in the neck, trouble swallowing, or lasting hoarseness",
  little_urine: "Very little urine or dizzy on standing",
  mood: "New or worse depression or thoughts of self-harm",
  allergic: "Swelling of face, lips, or throat, or hard to breathe",
});
export const CHECKIN_URGENT_MESSAGE =
  "Some of what you checked can be serious. Don't wait for your physician's review. " +
  "If it is severe, or you have trouble breathing, call 911 or go to the nearest ER now. " +
  "For thoughts of self-harm, call or text 988. Otherwise call (731) 415-0724. " +
  "Your check-in was still sent to your physician.";

function pickList(value, allowed, max = 12) {
  if (!Array.isArray(value)) return [];
  const out = [];
  for (const v of value.slice(0, max)) {
    if (typeof v === "string" && Object.hasOwn(allowed, v) && !out.includes(v)) out.push(v);
  }
  return out;
}

/** Validated check-in fields, or { error }. Pure, for tests. */
export function parseCheckin(b = {}) {
  const raw = String(b.weight_lb ?? "").trim();
  const weight = raw === "" ? null : Number(raw);
  if (weight !== null && (!Number.isFinite(weight) || weight < 70 || weight > 800)) {
    return { error: "Enter your weight in pounds, from 70 to 800, or leave it blank." };
  }
  const med = Object.hasOwn(CHECKIN_MEDS, b.medication) ? b.medication : "";
  if (!med) return { error: "Choose the GLP-1 you take, or Not taking a GLP-1." };
  // No GLP-1 means no dose and no missed doses, even if hidden fields were filled first.
  const missed = med === "none" ? "na" : (Object.hasOwn(CHECKIN_MISSED, b.missed) && b.missed !== "na" ? b.missed : "");
  if (!missed) return { error: "Tell your physician about missed doses." };
  const dose = med === "none" ? "" : clean(b.dose, 40);
  const note = clean(b.note, 1000);
  const sideEffects = pickList(b.side_effects, CHECKIN_SIDE_EFFECTS);
  const warnings = pickList(b.warnings, CHECKIN_WARNINGS);
  if (weight === null && med === "none" && !sideEffects.length && !warnings.length && note.length < 3) {
    return { error: "Add your weight or a short note so there is something for your physician to review." };
  }
  return {
    weight: weight === null ? null : Math.round(weight * 10) / 10,
    med,
    dose,
    missed,
    sideEffects,
    warnings,
    note,
    urgent: warnings.length > 0,
  };
}

/** Akute task text for a check-in. Patient-reported, not verified. Pure, for tests. */
export function checkinTaskText(c) {
  const lines = [
    "Monthly check-in sent from My care on ispry.ai (patient-reported, not verified).",
    "",
  ];
  if (c.urgent) {
    lines.push(`WARNING SIGNS REPORTED: ${c.warnings.map((k) => CHECKIN_WARNINGS[k]).join("; ")}.`);
    lines.push("The patient was told not to wait: 911 or the ER if severe, 988 for self-harm thoughts, otherwise call the practice.");
    lines.push("");
  }
  lines.push(`Weight: ${c.weight === null ? "Not reported" : `${c.weight} lb (patient-reported)`}`);
  lines.push(`GLP-1: ${CHECKIN_MEDS[c.med]}${c.dose ? `, dose as reported: ${c.dose}` : ""}`);
  lines.push(`Missed doses: ${CHECKIN_MISSED[c.missed]}`);
  lines.push(`Side effects: ${c.sideEffects.length ? c.sideEffects.map((k) => CHECKIN_SIDE_EFFECTS[k]).join(", ") : "None reported"}`);
  if (!c.urgent) lines.push(`Warning signs: none of the ${Object.keys(CHECKIN_WARNINGS).length} listed`);
  lines.push(`Note: ${c.note || "None"}`);
  lines.push("");
  lines.push("Located in Tennessee: confirmed by patient. Signed in with a confirmed email matching this chart.");
  lines.push("A check-in does not count as one of the member's monthly visits.");
  return lines.join("\n");
}

const VISIT_QUESTION_CLOSED = "The follow-up window for that visit has closed. A new problem needs a new visit.";
const VISIT_REFUNDED = "That visit was refunded, so a follow-up question isn't open. A new problem needs a new visit.";
const VISIT_INELIGIBLE = "That visit isn't open for a follow-up question. A new problem needs a new visit.";

function json(res, code, obj) {
  res.statusCode = code;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.end(JSON.stringify(obj));
}

const clean = (s, max) => String(s ?? "").replace(/[<>]/g, "").trim().slice(0, max);

export { sessionUser, summarizeSubscriptions };

async function membershipFor(email, userId) {
  try {
    const access = await resolveMembership(email, { userId });
    return displayMembership(access);
  } catch (e) {
    console.warn("member: membership", String(e?.message || e).slice(0, 120));
    return { status: "unknown", date: null, benefits: false, stripe_status: null };
  }
}

/** linked: true | false | null (lookup failed — unknown, not "no chart"). */
export async function chartFor(email) {
  if (!akuteConfigured()) return { linked: null, used: null };
  try {
    const patientId = await findPatientByEmail(email);
    if (!patientId) return { linked: false, used: null };
    let used = null;
    try { used = await visitsThisMonth(patientId); } catch { /* advisory */ }
    return { linked: true, used };
  } catch (e) {
    console.warn("member: akute", String(e?.message || e).slice(0, 120));
    return { linked: null, used: null };
  }
}

export default async function handler(req, res) {
  if (req.method !== "GET" && req.method !== "POST") return json(res, 405, { error: "GET or POST only" });

  // Config probe for the uptime check — no session, never calls Supabase, Stripe or Akute.
  if (req.method === "GET" && String(req.url || "").includes("check=1")) {
    return json(res, 200, {
      ok: true,
      akute_configured: akuteConfigured(),
      stripe_configured: Boolean(process.env.STRIPE_SECRET_KEY),
    });
  }
  if (!originAllowed(req)) return json(res, 403, { error: "forbidden_origin" });

  const isPost = req.method === "POST";
  const rl = await rateLimit(req, isPost
    ? { name: "member-request", limit: 5, windowMs: 10 * 60_000 }
    : { name: "member", limit: 30, windowMs: 60_000 });
  if (!rl.ok) {
    res.setHeader("Retry-After", String(Math.max(1, Math.ceil((rl.resetAt - Date.now()) / 1000))));
    return json(res, 429, { error: "Please wait a few minutes and try again." });
  }

  const user = await sessionUser(req);
  if (!user) return json(res, 401, { error: "signed_out" });

  if (!isPost) {
    // Optional ?forms=<kind> from this browser's last intake; only known slugs are honored.
    const asked = (String(req.url || "").match(/[?&]forms=([a-z-]{1,20})(?:&|$)/) || [])[1] || "";
    const formsKind = Object.hasOwn(FORMS_BUNDLES, asked) ? asked : "";
    const membership = await membershipFor(user.email, user.id);
    // Chat only needs the benefit bit. Skip the chart lookup.
    if (String(req.url || "").includes("scope=benefits")) {
      return json(res, 200, { ok: true, membership });
    }
    const chart = await chartFor(user.email);
    const visitQuestion = await loadVisitQuestion(user.email);
    const refill = await refillPrefFor(user.email);
    return json(res, 200, {
      ok: true,
      membership,
      // null = could not check; the page keeps the request form and lets POST decide.
      chart_linked: chart.linked,
      visit_question: {
        open: visitQuestion.open === true,
        until: visitQuestion.until || null,
        days: visitQuestion.days || followupDays(),
        reason: visitQuestion.open ? "open" : (visitQuestion.reason || "no_visit"),
      },
      refill_reminders: { opted_in: refill.opted_in === true },
      visits: {
        cap: CAP,
        used: chart.used,
        left: chart.used === null ? null : Math.max(0, CAP - chart.used),
      },
      links: {
        portal_url: portalUrl(),
        join_url: checkoutUrl(),
        visit_url: publicVisitUrl() || null,
        visit_mode: visitCheckoutMode(),
        forms_url: formsFollowUrl(formsKind) || null,
        forms_kind: formsKind || null,
        booking_url: bookingFollowUrl() || null,
        chart_url: AKUTE_PORTAL_URL,
      },
    });
  }

  let b = req.body;
  if (typeof b === "string") { try { b = JSON.parse(b); } catch { b = null; } }
  if (!b) return json(res, 400, { error: "Invalid request" });
  if (b.website) return json(res, 200, { ok: true }); // honeypot

  if (b.action === "refill_pref") {
    const saved = await setRefillOptIn(user.email, b.opted_in === true);
    if (!saved.ok && saved.reason === "not_configured") return json(res, 503, { error: "not_configured" });
    if (!saved.ok) return json(res, 502, { error: "We couldn't save that preference. Please try again." });
    return json(res, 200, { ok: true, refill_reminders: { opted_in: saved.opted_in === true } });
  }

  if (b.action === "checkin") return checkin(req, res, b, user);

  const kind = Object.hasOwn(REQUEST_KINDS, b.kind) ? b.kind : "";
  const message = clean(b.message, 2000);
  if (!kind) return json(res, 400, { error: "Choose what this request is about." });
  if (message.length < 10) return json(res, 400, { error: "Add a sentence or two so your physician knows what you need." });
  if (b.in_tennessee !== true) {
    return json(res, 400, { error: "iSpry can only treat patients located in Tennessee at the time of the request." });
  }
  const access = await resolveMembership(user.email, { userId: user.id });
  const denial = memberBenefitDenial(access);
  let visitQuestion = false;
  if (denial) {
    const visitOffer = { visit_url: publicVisitUrl() || null, visit_mode: visitCheckoutMode() };
    const window = kind === "question" ? await loadVisitQuestion(user.email) : { open: false, reason: "no_visit" };
    const gate = visitQuestionDecision({ benefits: false, kind, window, turnstile: { ok: true } });
    if (!gate.allow) {
      if (gate.code === "question_window_closed") {
        return json(res, 402, {
          code: "question_window_closed",
          error: VISIT_QUESTION_CLOSED,
          until: gate.until,
          ...visitOffer,
        });
      }
      if (gate.code === "visit_refunded" || gate.code === "visit_ineligible") {
        return json(res, 402, {
          code: gate.code,
          error: gate.code === "visit_refunded" ? VISIT_REFUNDED : VISIT_INELIGIBLE,
          ...visitOffer,
        });
      }
      return json(res, 402, {
        ...denial,
        ...visitOffer,
        join_url: checkoutUrl(),
      });
    }
    const turnstile = await verifyTurnstile(b.turnstile_token, clientIp(req));
    if (!turnstile.ok) return json(res, 403, { error: "bot_check" });
    visitQuestion = true;
  }
  if (!akuteConfigured() || !process.env.AKUTE_USER_ID) return json(res, 503, { error: "not_configured" });

  try {
    const patientId = await findPatientByEmail(user.email);
    if (!patientId) {
      // No chart under this email yet: a request needs a patient to attach to.
      return json(res, 409, { error: "no_chart" });
    }
    const label = REQUEST_KINDS[kind];
    let reviewLine = "";
    if (!visitQuestion) {
      const recorded = await recordCoveredVisit({ userId: user.id, email: user.email, source: "member" });
      reviewLine = reviewChartLine(recorded.id);
      if (!recorded.saved && recorded.reason && recorded.reason !== "not_configured") {
        console.error("member visit record", recorded.reason);
        await notifyPhysician({
          subject: "iSpry: member visit was not recorded for an ineligibility refund",
          text: physicianStoreFailureText(recorded.reason),
        });
      }
    }
    const task = await createTask({
      title: visitQuestion
        ? "iSpry visit question — follow-up on a one-time visit"
        : `iSpry member request — ${label}`,
      description: visitQuestion
        ? "Follow-up question about a one-time visit, sent from My care on ispry.ai (patient-written, not verified).\n\n" +
          `${message}\n\n` +
          "Located in Tennessee: confirmed by patient. Signed in with a confirmed email matching this chart. " +
          "This is a question about a paid one-time visit, not a membership refill."
        : `${label} sent from the signed-in member page on ispry.ai (patient-written, not verified).\n\n` +
          `${message}\n\n` +
          "Located in Tennessee: confirmed by patient. Signed in with a confirmed email matching this chart." +
          (reviewLine ? `\n${reviewLine}` : ""),
      patientId,
      ownerId: String(process.env.AKUTE_USER_ID).trim(),
      priority: "p2",
      tags: visitQuestion ? ["iSpry", "visit question"] : ["iSpry", "member request", kind],
    });
    await noteMemberRequest({
      email: user.email,
      patientId,
      taskId: task?.taskId || "",
      kind: visitQuestion ? "visit_question" : kind,
      source: visitQuestion ? "visit_question" : "member_request",
    });
    await notifyPhysician(visitQuestion
      ? {
        subject: "iSpry: new visit question",
        text: "A follow-up question about a one-time visit is waiting in Akute.\n\nOpen Akute to review.",
      }
      : {
        subject: "iSpry: new member request",
        text: "A member request task is waiting in Akute.\n\nOpen Akute to review.",
      });
    return json(res, 200, { ok: true });
  } catch (e) {
    console.error("member request error:", String(e?.message || e).slice(0, 200));
    return json(res, 502, { error: "We couldn't send this to your physician right now. Please try again shortly, or call (731) 415-0724." });
  }
}

async function checkin(req, res, b, user) {
  const c = parseCheckin(b);
  if (c.error) return json(res, 400, { error: c.error });
  if (b.in_tennessee !== true) {
    return json(res, 400, { error: "iSpry can only treat patients located in Tennessee at the time of the request." });
  }
  const access = await resolveMembership(user.email, { userId: user.id });
  const denial = memberBenefitDenial(access);
  if (denial) {
    return json(res, 402, {
      ...denial,
      visit_url: publicVisitUrl() || null,
      visit_mode: visitCheckoutMode(),
      join_url: checkoutUrl(),
    });
  }
  if (!akuteConfigured() || !process.env.AKUTE_USER_ID) return json(res, 503, { error: "not_configured" });
  try {
    const patientId = await findPatientByEmail(user.email);
    if (!patientId) return json(res, 409, { error: "no_chart" });
    // Not recorded as a covered visit: a check-in is not one of the monthly visits.
    await createTask({
      title: `iSpry monthly check-in — weight and GLP-1${c.urgent ? " — WARNING SIGNS" : ""}`,
      description: checkinTaskText(c),
      patientId,
      ownerId: String(process.env.AKUTE_USER_ID).trim(),
      priority: c.urgent ? "p1" : "p2",
      tags: c.urgent ? ["iSpry", "check-in", "warning signs"] : ["iSpry", "check-in"],
    });
    await notifyPhysician({
      subject: `iSpry: new member check-in${c.urgent ? " (flagged)" : ""}`,
      text: "A member check-in task is waiting in Akute." +
        (c.urgent ? "\n\nThe patient checked a warning sign. Open Akute to read it. This email has no clinical detail." : "") +
        "\n\nOpen Akute to review.",
    });
    return json(res, 200, { ok: true, urgent: c.urgent, message: c.urgent ? CHECKIN_URGENT_MESSAGE : null });
  } catch (e) {
    console.error("member checkin error:", String(e?.message || e).slice(0, 200));
    return json(res, 502, {
      error: "We couldn't send this to your physician right now. Please try again shortly, or call (731) 415-0724.",
      ...(c.urgent ? { message: CHECKIN_URGENT_MESSAGE.replace(" Your check-in was still sent to your physician.", "") } : {}),
    });
  }
}
