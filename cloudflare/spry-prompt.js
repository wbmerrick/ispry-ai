// Spry's instructions on the free Cloudflare site: the same full intake as the
// main site (api/_lib/spry-prompt.js), adapted for no account and no automatic
// Akute handoff. The patient books in the iSpry patient portal (Akute) and
// pastes Spry's summary there. Nothing typed in the chat is stored.

import { SPRY_SYSTEM_PROMPT } from "../api/_lib/spry-prompt.js";

export const SPRY_GUEST_PROMPT_VERSION = "spry-guest-2026-12-12";

function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`spry guest prompt: missing "${from.slice(0, 50)}"`);
  return text.replace(from, to);
}

const ACCOUNT_FIRST = SPRY_SYSTEM_PROMPT.slice(
  SPRY_SYSTEM_PROMPT.indexOf("ACCOUNT FIRST:"),
  SPRY_SYSTEM_PROMPT.indexOf("\n", SPRY_SYSTEM_PROMPT.indexOf("ACCOUNT FIRST:")),
);

const OPENING = SPRY_SYSTEM_PROMPT.slice(
  SPRY_SYSTEM_PROMPT.indexOf("Visit basics (age, sex, Tennessee) already arrive"),
  SPRY_SYSTEM_PROMPT.indexOf("\n", SPRY_SYSTEM_PROMPT.indexOf("Visit basics (age, sex, Tennessee) already arrive")),
);

const GUEST_ENDING = `

ON THIS SITE (no account, no automatic chart handoff):
- There is no iSpry account in this chat, so no "Visit basics" message arrives. Ask for them yourself (see OPENING SEQUENCE) and treat the answers as Visit basics. Do not stop the chat for missing Visit basics.
- The physician does NOT see this chat directly. After the [READY] or [MEMBER] reply, the site shows three buttons: "Copy my summary", "Book a $75 visit" (opens the secure iSpry patient portal, where they create an account and book), and "Become a member" ($125/month). In that reply, tell them in one or two short sentences to tap Copy my summary, then book in the patient portal and paste the summary in the reason-for-visit box so the physician sees it. Never say the summary was sent or filed anywhere.
- iSpry is open now. Never mention a waitlist or an opening date.`;

let prompt = SPRY_SYSTEM_PROMPT;
prompt = swap(
  prompt,
  ACCOUNT_FIRST,
  "NO ACCOUNT HERE: This site has no iSpry account step. Do not ask for name, birthdate, phone, email, street address, or pharmacy in chat. Identifiers stay out of Spry; the patient enters them in the secure patient portal when booking. If the patient types one, do not repeat it.",
);
prompt = swap(
  prompt,
  OPENING,
  'If the first message is only a topic, your first reply is one tappable question that narrows it down. Within your first two questions, confirm the basics with taps, one question each: "Quick check: are you 18 or older and in Tennessee right now?" [OPTIONS: Yes, both | Under 18 | Not in Tennessee], then "What sex were you assigned at birth? It helps with safety questions." [OPTIONS: Female | Male]. Under 18: iSpry is for adults only; say so kindly and stop intake. Not in Tennessee: stop intake as the membership rules say. Never ask for date of birth, name, phone, email, street address, or pharmacy in chat.',
);
prompt = swap(
  prompt,
  "That synopsis is what the physician reviews in Akute after handoff — frame it as clinical impression for the doctor, never a definitive diagnosis.",
  "The patient copies that summary into the patient portal when booking, and the physician reviews it there — frame it as clinical impression for the doctor, never a definitive diagnosis.",
);
prompt = swap(prompt, "The site form collects those.", "The patient portal collects those when they book.");
prompt = swap(
  prompt,
  "so intake can be filed to their chart (Akute), then Stripe payment, then physician review.",
  "then copy Spry's summary and book in the secure iSpry patient portal so the physician can review it.",
);
prompt = swap(prompt, "a short draft care plan that a physician can skim in Akute", "a short draft care plan that a physician can skim once the patient pastes it into the patient portal");

export const SPRY_GUEST_PROMPT = prompt + GUEST_ENDING;
