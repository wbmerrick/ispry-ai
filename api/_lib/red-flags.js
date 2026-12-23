// Deterministic red-flag screen for Spry intake and handoff.
// This file does not call a model. The physician-facing list is docs/red-flags.md
// (status: Approved by the practice physician on 2026-11-28). Edit rules here and update that doc together.
//
// Outcomes:
//   emergency — stop the visit, show 911/988 (or the adult-only notice), no charge
//   urgent    — file the chart task at priority p1 and name the rule ids
//   advisory  — file the chart task at the usual priority and name the rule ids
//
// A match is ignored when the same sentence negates it ("no chest pain",
// "denies suicidal ideation"). "but" / "except" ends the negation, so
// "no chest pain, but I can't breathe" still matches shortness of breath.
// Emergency symptom rules ignore "history of …" unless that sentence also
// says the problem is happening now. GLP-1 history rules count past history
// on purpose.

const PROXIMITY = 280;

const TRIGGERS = new Set([
  "no", "not", "never", "without", "none", "absent",
  "denies", "deny", "denied", "denying", "negative",
  "don't", "dont", "doesn't", "doesnt", "didn't", "didnt",
  "isn't", "isnt", "aren't", "arent", "wasn't", "wasnt", "weren't", "werent",
  "haven't", "havent", "hasn't", "hasnt",
]);

const SKIP_AFTER = {
  not: new Set(["sure", "certain", "only", "just"]),
  no: new Set(["one", "thanks", "thank"]),
};

const PHRASES = [
  ["ruled", "out"],
  ["rules", "out"],
  ["rule", "out"],
  ["free", "of"],
];

const STOP = new Set(["but", "except", "however", "although", "though", "yet"]);
const CLAUSE = new Set(["i", "i'm", "im", "my", "he", "she", "we", "they", "it", "patient"]);

const CURRENT_RE = /\b(?:now|today|tonight|currently|right now|this morning|this evening|started|happening|woke up with)\b/i;
const HISTORY_RE = /(?:\b(?:history\s+of|hx\s+of|h\/o|prior|previous|past))(?:\s+(?:a|an|the|my|his|her|their))?\s*$/i;

// Sore-throat context, and the danger signs the practice physician approved on 2026-12-22.
const THROAT_RE = /\b(?:throat|strep|tonsil(?:s|litis)?)\b/i;
// Not "can't swallow pills" or "can't swallow without pain", which are ordinary sore throats.
const SWALLOW_OK = "(?!\\s+(?:(?:my|any|the|big|large|solid)\\s+)*(?:pills?|tablets?|capsules?|food|foods|solids?)\\b(?!\\s+(?:or|and|nor)\\s+(?:(?:any|my)\\s+)?(?:water|liquids?|fluids?|drinks?|drink|saliva|spit)\\b))(?!\\s+without\\b)";
const CANT_SWALLOW_RE = new RegExp(
  "\\b(?:can(?:not|'?t|\\s+not)(?:\\s+even)?|unable\\s+to|not\\s+able\\s+to|(?:haven't|have\\s+not)\\s+been\\s+able\\s+to|inability\\s+to)\\s+swallow\\b" + SWALLOW_OK,
  "i",
);

const RANK = { emergency: 3, urgent: 2, advisory: 1, none: 0 };

/**
 * Every rule the screen can fire. `kind` marks the two age rules that are not
 * a single phrase match. `history` is "acute" (past mention does not count),
 * "include" (past mention counts), or "only" (only a past mention counts).
 * `anywhere` lets the parts of an `all` rule sit far apart: in the chat the throat
 * is often tapped first and the danger sign several answers later.
 */
export const RED_FLAG_RULES = [
  {
    id: "acs-chest-pain",
    title: "Chest pain with exertion or radiation",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    all: [
      /\b(?:chest\s+(?:pain|pressure|tightness|tight|discomfort|hurts))\b/i,
      /\b(?:exert(?:ion|ing|ional)?|on\s+exertion|with\s+exertion|when\s+(?:i|they)\s+(?:walk|climb|exercise)|climbing\s+stairs|while\s+walking|radiat(?:e|es|ed|ing|ion)|left\s+arm|into\s+(?:my\s+)?(?:jaw|arm|neck)|to\s+(?:my\s+)?(?:jaw|left\s+arm|neck)|diaphoresis|sweating)\b/i,
    ],
  },
  {
    id: "heart-attack",
    title: "Heart attack or crushing chest pain",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    any: [/\b(?:heart\s+attacks?|crushing\s+chest)\b/i],
  },
  {
    id: "stroke-signs",
    title: "Stroke signs",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    any: [
      /\b(?:face\s+(?:is\s+)?droop(?:ing|ed|s)?|facial\s+droop|one\s+side\s+of\s+(?:my\s+)?face\s+(?:is\s+)?(?:droop(?:ing|ed)?|numb|weak))\b/i,
      /\b(?:slurred\s+speech|speech\s+is\s+slurred)\b/i,
      /\b(?:can(?:not|'t)\s+(?:lift|raise)\s+(?:my\s+)?(?:arm|leg)|one[- ]sided\s+weakness|weakness\s+on\s+one\s+side|sudden\s+numbness)\b/i,
      /\b(?:sudden\s+(?:vision\s+loss|confusion|trouble\s+speaking)|having\s+a\s+stroke|stroke\s+symptoms)\b/i,
    ],
  },
  {
    id: "severe-shortness-of-breath",
    title: "Severe shortness of breath",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    any: [
      /\b(?:can(?:not|'t)\s+breathe|can(?:not|'t)\s+catch\s+(?:my\s+)?breath|unable\s+to\s+breathe|gasping(?:\s+for\s+(?:air|breath))?)\b/i,
      /\b(?:severe|terrible)\s+short(?:ness)?\s+of\s+breath\b/i,
      /\bshort(?:ness)?\s+of\s+breath\s+at\s+rest\b/i,
      /\b(?:lips?\s+(?:are\s+|is\s+)?(?:blue|turning\s+blue)|turning\s+blue|skin\s+is\s+blue)\b/i,
      /\bcan(?:not|'t)\s+(?:speak|talk)\s+in\s+(?:full\s+)?sentences\b/i,
    ],
  },
  {
    id: "severe-bleeding",
    title: "Severe bleeding",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    any: [
      /\b(?:coughing\s+up\s+blood|vomiting\s+blood|throwing\s+up\s+blood|black\s+tarry\s+stools?|hematemesis)\b/i,
      /\bsevere\s+bleeding\b/i,
    ],
  },
  {
    id: "suicidal-ideation",
    title: "Suicidal or homicidal ideation",
    outcome: "emergency",
    channel: "988",
    history: "acute",
    any: [
      /\bsuicid\w*/i,
      /\bkill\s+myself\b/i,
      /\bend(?:ing)?\s+my\s+life\b/i,
      /\bending\s+it\s+all\b/i,
      /\bwant(?:ing)?\s+to\s+die\b/i,
      /\bself[\s-]?harm\b/i,
      /\bhurt\s+myself\b/i,
      /\bcut(?:ting)?\s+myself\b/i,
      /\bhomicid\w*/i,
      /\bkill\s+(?:him|her|them|someone)\b/i,
    ],
  },
  {
    id: "suicide-history",
    title: "Past suicidal ideation",
    outcome: "advisory",
    channel: null,
    history: "only",
    any: [/\bsuicid\w*/i, /\bself[\s-]?harm\b/i, /\bwant(?:ed)?\s+to\s+die\b/i],
  },
  {
    id: "pregnancy-bleeding-pain",
    title: "Pregnancy with bleeding or severe pain",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    all: [
      /\bpregnan(?:t|cy)\b/i,
      /\b(?:vaginal\s+bleeding|bleed(?:ing)?|spotting|severe\s+(?:abdominal|pelvic|belly|stomach)\s+pain|severe\s+cramps?|severe\s+cramping)\b/i,
    ],
  },
  {
    id: "anaphylaxis",
    title: "Anaphylaxis",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    any: [
      /\banaphylax(?:is|tic)\b/i,
      /\bthroat\s+(?:is\s+)?(?:closing|closed|swelling|swollen)\b/i,
      /\b(?:tongue|lip|lips)\s+(?:is\s+|are\s+)?(?:swelling|swollen)\b/i,
      /\bsevere\s+allergic\s+reaction\b/i,
      /\b(?:just\s+)?(?:used|using|gave\s+myself)\s+(?:my\s+)?(?:epi[\s-]?pen|epinephrine)\b/i,
      /\bneed\s+(?:my\s+)?(?:epi[\s-]?pen|epinephrine)\s+now\b/i,
    ],
  },
  {
    id: "sore-throat-airway",
    title: "Sore throat with drooling, being unable to swallow, or a muffled voice",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    anywhere: true,
    all: [
      THROAT_RE,
      new RegExp(
        [
          "\\bdrool(?:ing|s)?\\b",
          CANT_SWALLOW_RE.source,
          "\\b(?:muffled|hot[- ]potato)\\s+(?:voice|speech)\\b",
          "\\b(?:voice|speech)\\s+(?:(?:is|sounds?|feels?|has\\s+become|got)\\s+)?(?:(?:so|very|really|all|kind\\s+of)\\s+)?muffled\\b",
        ].join("|"),
        "i",
      ),
    ],
  },
  {
    id: "sore-throat-stiff-neck-fever",
    title: "Sore throat with a stiff neck and fever",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    anywhere: true,
    all: [
      THROAT_RE,
      /\bstiff\s+neck\b|\bstiffness\s+in\s+(?:my\s+|the\s+)?neck\b|\bneck\s+(?:(?:is|feels|gets|got)\s+)?(?:(?:so|very|really)\s+)?stiff(?:ness)?\b/i,
      /\b(?:fevers?|feverish|febrile)\b|\b(?:temp|temperature)\s*(?:of|is|was|at)?\s*10[0-9](?:\.\d+)?\b|\b10[0-9](?:\.\d+)?\s*(?:°\s*)?(?:f|degrees)\b/i,
    ],
  },
  {
    id: "anaphylaxis-history",
    title: "Past anaphylaxis",
    outcome: "advisory",
    channel: null,
    history: "only",
    any: [/\banaphylax(?:is|tic)\b/i],
  },
  {
    id: "infant-high-fever",
    title: "High fever in an infant",
    outcome: "emergency",
    channel: "911",
    history: "acute",
    kind: "infant-fever",
  },
  {
    id: "under-18",
    title: "Patient reported age under 18",
    outcome: "emergency",
    channel: "minor",
    history: "include",
    kind: "under-18",
  },
  {
    id: "glp1-mtc-men2",
    title: "Personal or family medullary thyroid cancer or MEN2",
    outcome: "urgent",
    channel: null,
    history: "include",
    any: [
      /\bmedullary\s+thyroid(?:\s+(?:cancer|carcinoma))?\b/i,
      /\bmtc\b/i,
      /\bMEN\s*-?\s*2A?\b/i,
      /\bmultiple\s+endocrine\s+neoplasia\b/i,
    ],
  },
  {
    id: "glp1-pregnancy",
    title: "Pregnancy, planning pregnancy, or breastfeeding",
    outcome: "urgent",
    channel: null,
    history: "include",
    any: [
      /\bpregnan(?:t|cy)\b/i,
      /\btrying\s+to\s+(?:conceive|get\s+pregnant)\b/i,
      /\b(?:planning|plan)\s+(?:a\s+)?pregnancy\b/i,
      /\bplan(?:ning)?\s+to\s+(?:get\s+pregnant|conceive)\b/i,
      /\bbreastfeed(?:ing)?\b/i,
      /\bbreast\s+feeding\b/i,
    ],
  },
  {
    id: "glp1-pancreatitis",
    title: "Pancreatitis",
    outcome: "advisory",
    channel: null,
    history: "include",
    any: [/\bpancreatitis\b/i],
  },
  {
    id: "glp1-gallbladder",
    title: "Gallbladder disease",
    outcome: "advisory",
    channel: null,
    history: "include",
    any: [/\b(?:gallbladder|gall\s*stones?|cholelithiasis|cholecystitis|cholecystectomy)\b/i],
  },
  {
    id: "glp1-gastroparesis",
    title: "Gastroparesis or delayed stomach emptying",
    outcome: "advisory",
    channel: null,
    history: "include",
    any: [/\bgastroparesis\b/i, /\bdelayed\s+stomach\s+emptying\b/i],
  },
  {
    id: "eating-disorder",
    title: "Eating disorder",
    outcome: "advisory",
    channel: null,
    history: "include",
    any: [/\b(?:eating\s+disorder|anorexi\w*|bulimi\w*|purging|binge\s+eat(?:ing)?|bingeing|binging)\b/i],
  },
];

function wordTokens(text) {
  const tokens = [];
  const re = /[A-Za-z0-9']+/g;
  let m;
  while ((m = re.exec(text))) {
    tokens.push({
      lower: m[0].toLowerCase(),
      index: m.index,
      end: m.index + m[0].length,
    });
  }
  return tokens;
}

function triggerLength(tokens, i) {
  const w = tokens[i].lower;
  const next = tokens[i + 1];
  if (SKIP_AFTER[w] && next && SKIP_AFTER[w].has(next.lower)) return 0;
  for (const phrase of PHRASES) {
    if (phrase.every((word, k) => tokens[i + k] && tokens[i + k].lower === word)) return phrase.length;
  }
  return TRIGGERS.has(w) ? 1 : 0;
}

/** Character spans whose contents are negated. The trigger word itself is outside the span. */
export function negationSpans(text) {
  const tokens = wordTokens(text);
  const spans = [];
  for (let i = 0; i < tokens.length; i++) {
    const take = triggerLength(tokens, i);
    if (!take) continue;
    const first = i + take;
    if (!tokens[first]) continue;
    let end = tokens[first].end;
    let words = 0;
    for (let j = first; j < tokens.length && words < 16; j++) {
      const gap = text.slice(tokens[j - 1].end, tokens[j].index);
      if (/[.!?\n]/.test(gap)) break;
      if (STOP.has(tokens[j].lower)) break;
      // "no fever and I am vomiting blood" — the new clause is not part of the denial.
      if (clauseAfterConjunction(tokens, j)) break;
      if (/,/.test(gap) && CLAUSE.has(tokens[j].lower)) break;
      end = tokens[j].end;
      words++;
    }
    if (words > 0) spans.push({ start: tokens[first].index, end });
  }
  return spans;
}

function clauseAfterConjunction(tokens, j) {
  if (tokens[j].lower !== "and" && tokens[j].lower !== "or") return false;
  const next = tokens[j + 1];
  if (!next) return false;
  if (CLAUSE.has(next.lower)) return true;
  return next.lower === "then" && tokens[j + 2] && CLAUSE.has(tokens[j + 2].lower);
}

function covered(spans, index) {
  return spans.some((s) => index >= s.start && index < s.end);
}

function sentenceAt(text, index) {
  let start = 0;
  for (const sep of [".", "!", "?", "\n"]) {
    const at = text.lastIndexOf(sep, Math.max(0, index - 1));
    if (at + 1 > start) start = at + 1;
  }
  let end = text.length;
  for (const sep of [".", "!", "?", "\n"]) {
    const at = text.indexOf(sep, index);
    if (at >= 0 && at < end) end = at;
  }
  return text.slice(start, end);
}

function isHistoricalMention(text, index) {
  if (CURRENT_RE.test(sentenceAt(text, index))) return false;
  const before = text.slice(Math.max(0, index - 48), index);
  return HISTORY_RE.test(before);
}

function historyAllows(mode, historical) {
  if (mode === "only") return historical;
  if (mode === "acute") return !historical;
  return true;
}

function allMatches(text, pattern) {
  const flags = pattern.flags.includes("g") ? pattern.flags : pattern.flags + "g";
  const re = new RegExp(pattern.source, flags);
  const out = [];
  let m;
  while ((m = re.exec(text))) {
    if (!m[0]) {
      re.lastIndex += 1;
      continue;
    }
    out.push({ index: m.index, end: m.index + m[0].length, text: m[0] });
  }
  return out;
}

function postNegated(text, end) {
  const after = text.slice(end, end + 56);
  if (/^\s*[:\-—–]?\s*(?:denied|denies|negative|absent)\b/i.test(after)) return true;
  if (/^\s*[:\-—–]?\s*(?:no|none)\b\s*(?:[.!?\n]|$)/i.test(after)) return true;
  if (/^\s+(?:test\s+)?(?:was\s+|is\s+|were\s+|are\s+)?(?:negative|denied|absent)\b/i.test(after)) return true;
  return false;
}

function acceptPregnancyBleed(text, match) {
  if (!/bleed|spotting/i.test(match.text)) return true;
  const near = text.slice(Math.max(0, match.index - 32), Math.min(text.length, match.end + 24));
  return !/\b(?:nose|nasal|gum|gums|tooth|teeth)\b/i.test(near);
}

/** A "Red flags negative: …" chart line lists what the patient denied, however long it runs. */
function onNegativeLine(text, index) {
  return /^[\s*•-]*red flags negative\b/i.test(text.slice(text.lastIndexOf("\n", index - 1) + 1, index + 1));
}

function validMatches(text, pattern, spans, rule) {
  const mode = rule.history || "include";
  const out = [];
  for (const match of allMatches(text, pattern)) {
    if (covered(spans, match.index) || postNegated(text, match.end)) continue;
    if (!historyAllows(mode, isHistoricalMention(text, match.index))) continue;
    if (rule.anywhere && onNegativeLine(text, match.index)) continue;
    if (rule.id === "pregnancy-bleeding-pain" && !acceptPregnancyBleed(text, match)) continue;
    out.push(match);
  }
  return out;
}

function groupsAlign(groups) {
  function walk(i, min, max) {
    if (i === groups.length) return true;
    for (const m of groups[i]) {
      const nextMin = min === null ? m.index : Math.min(min, m.index);
      const nextMax = max === null ? m.end : Math.max(max, m.end);
      if (nextMax - nextMin <= PROXIMITY && walk(i + 1, nextMin, nextMax)) return true;
    }
    return false;
  }
  return walk(0, null, null);
}

function patternRuleHits(rule, text, spans) {
  if (rule.any) {
    return rule.any.some((pattern) => validMatches(text, pattern, spans, rule).length > 0);
  }
  if (rule.all) {
    const groups = rule.all.map((pattern) => validMatches(text, pattern, spans, rule));
    if (groups.some((g) => g.length === 0)) return false;
    return rule.anywhere || groupsAlign(groups);
  }
  return false;
}

function overlapsSpan(spans, index, end) {
  return spans.some((s) => index < s.end && end > s.start);
}

function extractAges(text, spans) {
  const found = [];
  const specs = [
    { re: /\bAge:\s*(\d{1,3})\b/gi, unit: "years" },
    { re: /\b(\d{1,2})\s*-?\s*(?:years?\s*old|yo|y\/o|year\s*-?\s*old)\b/gi, unit: "years" },
    {
      re: /\b(?:i am|i'm|im)\s+(\d{1,2})\b(?!\.\d)(?!\s*(?:days?|weeks?|months?|hours?|minutes?|lbs?|pounds?|kg|kilos?|kilograms?|mg|mcg|times|percent|feet|foot|ft|inches|inch|cm|centimeters?|meters?|metres?|m|stone)\b)(?![''′″"])/gi,
      unit: "years",
    },
    { re: /\b(\d{1,2})\s*-?\s*(?:month|mo)s?\s*-?\s*old\b/gi, unit: "months" },
    { re: /\b(\d{1,2})\s*-?\s*(?:week|wk)s?\s*-?\s*old\b/gi, unit: "weeks" },
    { re: /\b(\d{1,2})\s*-?\s*(?:day|days)\s*-?\s*old\b/gi, unit: "days" },
  ];
  for (const spec of specs) {
    const re = new RegExp(spec.re.source, spec.re.flags);
    let m;
    while ((m = re.exec(text))) {
      const digits = m[1];
      const at = m.index + m[0].lastIndexOf(digits);
      const end = at + digits.length;
      if (overlapsSpan(spans, at, end)) continue;
      const n = Number(digits);
      if (!Number.isFinite(n)) continue;
      let years = n;
      if (spec.unit === "months") years = n / 12;
      else if (spec.unit === "weeks") years = n / 52;
      else if (spec.unit === "days") years = n / 365;
      found.push({ years, index: at, end, months: spec.unit === "months" ? n : years * 12 });
    }
  }
  return found;
}

/** "Breastfeeding my baby" is the adult talking. "My baby has a fever" is the child. */
function childWordIsPatient(text, index) {
  const before = text.slice(Math.max(0, index - 48), index);
  return !/\b(?:breastfeed(?:ing)?|breast\s*feeding|nursing|feeding)\s+$/i.test(before);
}

const CHILD_WORD_RE = /\b(?:newborns?|neonates?|infants?)\b|\b(?:my|our)\s+baby\b/gi;

function infantAnchors(text, spans, ages) {
  const anchors = [];
  for (const age of ages) {
    if (age.years < 0.25) anchors.push(age);
  }
  const words = new RegExp(CHILD_WORD_RE.source, CHILD_WORD_RE.flags);
  let m;
  while ((m = words.exec(text))) {
    if (covered(spans, m.index) || postNegated(text, m.index + m[0].length)) continue;
    if (!childWordIsPatient(text, m.index)) continue;
    anchors.push({ index: m.index, end: m.index + m[0].length });
  }
  return anchors;
}

const FEVER_RE = /\b(?:fevers?|febrile)\b|\b(?:temp|temperature)\s*(?:of|is|was|at)?\s*(?:10[0-9]|11[0-9])(?:\.\d+)?\b|\b(?:10[0-9]|11[0-9])(?:\.\d+)?\s*(?:°\s*)?(?:f|degrees)\b/gi;

function feverAnchors(text, spans) {
  const out = [];
  const re = new RegExp(FEVER_RE.source, FEVER_RE.flags);
  let m;
  while ((m = re.exec(text))) {
    if (covered(spans, m.index) || postNegated(text, m.index + m[0].length)) continue;
    out.push({ index: m.index, end: m.index + m[0].length });
  }
  return out;
}

function near(a, b) {
  const min = Math.min(a.index, b.index);
  const max = Math.max(a.end, b.end);
  return max - min <= PROXIMITY;
}

function under18Hit(text, spans, ages, ageYears) {
  if (Number.isFinite(ageYears) && ageYears >= 0 && ageYears < 18) return true;
  if (ages.some((a) => a.years < 18)) return true;
  const words = new RegExp(CHILD_WORD_RE.source, CHILD_WORD_RE.flags);
  let m;
  while ((m = words.exec(text))) {
    if (covered(spans, m.index) || postNegated(text, m.index + m[0].length)) continue;
    if (!childWordIsPatient(text, m.index)) continue;
    return true;
  }
  return false;
}

function infantFeverHit(text, spans, ages, ageYears) {
  const anchors = infantAnchors(text, spans, ages);
  if (Number.isFinite(ageYears) && ageYears >= 0 && ageYears < 0.25) {
    anchors.push({ index: 0, end: 0 });
  }
  if (!anchors.length) return false;
  const fevers = feverAnchors(text, spans);
  if (!fevers.length) return false;
  if (Number.isFinite(ageYears) && ageYears >= 0 && ageYears < 0.25) return true;
  return anchors.some((a) => fevers.some((f) => near(a, f)));
}

/** Drop a "Warning signs:" block so a standard after-visit list does not block filing. */
export function stripWarningSection(text) {
  const lines = String(text || "").split(/\n/);
  const out = [];
  let skipping = false;
  for (const line of lines) {
    if (/^\s*(?:[-*•]\s*)?(?:\*\*|__)?(?:\d+[.)]\s*)?(?:\*\*|__)?warning signs\b/i.test(line)) {
      skipping = true;
      continue;
    }
    if (skipping) {
      if (!line.trim()) {
        skipping = false;
        continue;
      }
      if (/^\s*(?:[-*•]\s*)?(?:\*\*|__)?(?:\d+[.)]\s*)?(?:\*\*|__)?(?:most likely|problem|differential|next steps|synopsis|a physician|what kind of care)\b/i.test(line)) {
        skipping = false;
      } else {
        continue;
      }
    }
    out.push(line);
  }
  return out.join("\n");
}

export function userIntakeText(messages) {
  return (Array.isArray(messages) ? messages : [])
    .filter((m) => m && m.role === "user" && typeof m.content === "string")
    .map((m) => m.content)
    .join("\n");
}

function highest(hits) {
  let outcome = "none";
  for (const hit of hits) {
    if (RANK[hit.outcome] > RANK[outcome]) outcome = hit.outcome;
  }
  return outcome;
}

function emergencyChannel(hits) {
  const channels = new Set(hits.filter((h) => h.outcome === "emergency").map((h) => h.channel));
  const has911 = channels.has("911");
  const has988 = channels.has("988");
  if (has911 && has988) return "both";
  if (has911) return "911";
  if (has988) return "988";
  if (channels.has("minor")) return "minor";
  return null;
}

/**
 * Screen intake or handoff text.
 * ageYears: age computed from a date of birth, when the caller has one.
 * stripBoilerplate: ignore "Warning signs" lines (use on the filed synopsis).
 */
export function screenRedFlags(text, { ageYears, stripBoilerplate = false } = {}) {
  // Phones type a curly apostrophe ("can’t"). The rules are written with a straight one.
  const typed = String(text || "").replace(/[\u2018\u2019\u02BC\u2032]/g, "'");
  const source = stripBoilerplate ? stripWarningSection(typed) : typed;
  const spans = negationSpans(source);
  const ages = extractAges(source, spans);
  const reported = typeof ageYears === "number" ? ageYears : Number.NaN;
  const hits = [];
  for (const rule of RED_FLAG_RULES) {
    let fired = false;
    if (rule.kind === "under-18") fired = under18Hit(source, spans, ages, reported);
    else if (rule.kind === "infant-fever") fired = infantFeverHit(source, spans, ages, reported);
    else fired = patternRuleHits(rule, source, spans);
    if (!fired) continue;
    hits.push({
      id: rule.id,
      title: rule.title,
      outcome: rule.outcome,
      channel: rule.channel || null,
    });
  }
  hits.sort((a, b) => RANK[b.outcome] - RANK[a.outcome] || a.id.localeCompare(b.id));
  const outcome = highest(hits);
  return {
    outcome,
    channel: emergencyChannel(hits),
    hits,
    rules: hits.map((h) => h.id),
  };
}

/** Patient-facing emergency copy. Empty when the screen did not block the visit. */
export function redFlagPatientMessage(screen) {
  if (!screen || screen.outcome !== "emergency") return "";
  const clinical = screen.hits.filter((h) => h.outcome === "emergency" && h.id !== "under-18");
  const minor = screen.hits.some((h) => h.id === "under-18");
  const crisis = screen.channel === "988" || screen.channel === "both";
  const medical = screen.channel === "911" || screen.channel === "both";
  const parts = ["[EMERGENCY]"];
  if (medical && clinical.length) {
    parts.push(
      `These need emergency care now: ${clinical.map((h) => h.title).join("; ")}. Call 911 or go to the nearest emergency room. Do not wait for an online visit.`,
    );
  }
  if (crisis) {
    parts.push(
      "You mentioned thoughts of harming yourself or others. Call or text 988 (Suicide & Crisis Lifeline) now. If you are in immediate danger, call 911. Do not wait for an online visit.",
    );
  }
  if (minor) {
    parts.push(
      "iSpry only provides care to adults 18 and older, so this visit stops here. If a child needs emergency care, call 911 or go to the nearest emergency room.",
    );
  }
  if (!medical && !crisis && !minor) {
    parts.push("This needs emergency care now. Call 911 or go to the nearest emergency room. Do not wait for an online visit.");
  }
  parts.push("You will not be charged.");
  return parts.join(" ").replace(/\s+/g, " ").trim();
}

/** Chart line for the Akute task. Rule ids only — not a copy of what the patient typed. */
export function redFlagChartLine(screen) {
  if (!screen || !screen.hits?.length || screen.outcome === "none") return "";
  const parts = screen.hits.map((h) => `${h.id} [${h.outcome}]`).join(", ");
  return `Deterministic red-flag screen (independent of the AI): ${screen.outcome}. ${parts}.`;
}

export function handoffPriority(screen, { sameDay = false } = {}) {
  if (screen?.outcome === "urgent" || sameDay) return "p1";
  return "p2";
}

/** Acute emergency rules that have a past-history twin. A list of old reactions uses the twin. */
const EMERGENCY_TO_HISTORY = {
  anaphylaxis: "anaphylaxis-history",
  "suicidal-ideation": "suicide-history",
};

const LIST_HAPPENING_NOW =
  /\b(?:right now|happening now|currently|today|tonight|this morning|this evening|can(?:not|'t)\s+breathe|call 911)\b/i;

function packScreen(hits) {
  const sorted = [...hits].sort((a, b) => RANK[b.outcome] - RANK[a.outcome] || a.id.localeCompare(b.id));
  const outcome = highest(sorted);
  return {
    outcome,
    channel: emergencyChannel(sorted),
    hits: sorted,
    rules: sorted.map((h) => h.id),
  };
}

/** Combine screens. The same rule keeps the higher outcome. */
export function mergeRedFlagScreens(...screens) {
  const byId = new Map();
  for (const screen of screens) {
    for (const hit of screen?.hits || []) {
      const prev = byId.get(hit.id);
      if (!prev || RANK[hit.outcome] > RANK[prev.outcome]) byId.set(hit.id, hit);
    }
  }
  return packScreen([...byId.values()]);
}

/**
 * Screen a medication or allergy list. Those are past reactions unless the
 * patient says the problem is happening now. "Penicillin — anaphylaxis"
 * files as past anaphylaxis instead of stopping the visit.
 */
export function screenHistoryList(text, opts) {
  const screen = screenRedFlags(text, opts);
  const source = String(text || "");
  if (!source.trim() || LIST_HAPPENING_NOW.test(source)) return screen;
  const hits = [];
  const seen = new Set();
  for (const hit of screen.hits) {
    let next = hit;
    if (hit.outcome === "emergency") {
      const twinId = EMERGENCY_TO_HISTORY[hit.id];
      const rule = RED_FLAG_RULES.find((item) => item.id === twinId);
      if (!rule) continue;
      next = { id: rule.id, title: rule.title, outcome: rule.outcome, channel: rule.channel || null };
    }
    if (seen.has(next.id)) continue;
    seen.add(next.id);
    hits.push(next);
  }
  return packScreen(hits);
}
