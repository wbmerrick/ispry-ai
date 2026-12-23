# Deterministic red-flag screen

**Status: Approved by the practice physician on 2026-11-28. The two sore-throat rules were approved on 2026-12-22.**

These rules live in `api/_lib/red-flags.js`. They run on the server, on the patient's own words and on the synopsis filed at handoff. They do not call Spry and they do not depend on what the model says. The practice physician approved this list as written on 2026-11-28.

## What happens

- **Emergency** — Spry stops the chat and shows 911 or 988 guidance. Handoff does not create an Akute task and does not open Stripe. That includes no charge and no authorization hold. The patient is told they will not be charged.
- **Urgent** — Handoff still files the visit. The Akute task priority is forced to p1, the title says URGENT RED FLAG, and the description lists the rule ids.
- **Advisory** — Handoff files the visit at the usual priority (p1 only if the synopsis already says same-day) and lists the rule ids.

The physician email says only that a screen flagged the task. It does not name the rule or the symptoms. Resend is not under a BAA.

Rule ids in the chart are labels from this list. The screen does not paste an extra copy of the chat into the task.

## What the screen ignores

- A negation in the same sentence: "no chest pain", "denies suicidal ideation", "I do not want to die", "pregnancy test was negative", "no history of pancreatitis".
- A negation stops at "but" or "except", and at "and I" / "and my" when a new clause starts. "No chest pain, but I can't breathe" and "I have no fever and I am vomiting blood" still match the emergency in the second clause.
- A negation does not cross into the next sentence. An earlier "chest pain when I climb stairs" is not erased by a later "no chest pain".
- For emergency symptom rules, "history of …" does not count unless that same sentence says it is happening now ("today", "now", "started"). A family history of stroke, with no face droop or slurred speech, does not match stroke signs.
- GLP-1 history rules count a past or family history on purpose. That history is the contraindication.
- On handoff, a line that starts with "Warning signs" is skipped, including a numbered plan line such as "5) Warning signs to watch for". The lines under that heading are skipped until the next clinical heading. Spry chat does not skip those lines, because the patient is the one typing.
- Two parts of a combination rule have to sit near each other (about 280 characters). "Chest pain" in one part of a long note and "climbing stairs" much later do not combine.
- The sore-throat rules look across the whole intake, because the throat is often tapped first and the danger sign comes several answers later. They skip a "Red flags negative:" chart line.
- Curly apostrophes from phones ("can’t") are read the same as straight ones.
- "Not sure" does not count as a negation. Uncertainty still matches.

The live chat also keeps the older keyword screen (any chest pain, any trouble breathing, and the 988 phrases). That screen still runs first. These rules add the combinations and the cases that screen misses, and they are what handoff uses before a charge.

## Emergency — stop, show 911 or 988, no charge

### acs-chest-pain — Chest pain with exertion or radiation

Chest pain, pressure, tightness, or discomfort together with exertion (walking, climbing stairs, exercise), radiation (into the jaw, arm, or neck, or the word radiate), the left arm, or sweating. Both pieces have to be present. "No chest pain when I climb stairs" does not match. A past history does not match unless the sentence says it is happening now.

### heart-attack — Heart attack or crushing chest pain

The words "heart attack" or "crushing chest". A history of a heart attack, with nothing happening now, does not match.

### stroke-signs — Stroke signs

Any one of: face droop, slurred speech, inability to lift an arm or leg, one-sided weakness, sudden numbness, sudden vision loss, sudden confusion, sudden trouble speaking, "having a stroke", or "stroke symptoms". The word "stroke" by itself, including a family history of stroke, does not match.

### severe-shortness-of-breath — Severe shortness of breath

Can't breathe, gasping, severe or terrible shortness of breath, shortness of breath at rest, blue lips or turning blue, or unable to speak in sentences. Mild or "a little" shortness of breath does not match.

### severe-bleeding — Severe bleeding

Coughing up blood, vomiting blood, black tarry stools, or the words "severe bleeding". A nosebleed does not match this phrase list.

### suicidal-ideation — Suicidal or homicidal ideation

Current suicidal or homicidal language, wanting to die, self-harm, or wanting to kill oneself or someone else. The reply tells the patient to call or text 988, and to call 911 if they are in immediate danger. "I do not want to die" and "no suicidal thoughts" do not match. A "history of" mention is the advisory rule below, not this one, unless the sentence says it is happening now.

### pregnancy-bleeding-pain — Pregnancy with bleeding or severe pain

Pregnant (or the word pregnancy) together with bleeding, spotting, or severe abdominal, pelvic, belly, or stomach pain, or severe cramping. Nose, gum, or tooth bleeding next to the word does not count. "I'm pregnant and I have no bleeding" does not match.

### anaphylaxis — Anaphylaxis

Anaphylaxis, throat closing or swelling, tongue or lip swelling, a severe allergic reaction, or an epinephrine auto-injector just used or needed now. "Allergic to penicillin" does not match. A past history of anaphylaxis is the advisory rule, not this one, unless the reaction is happening now.

### sore-throat-airway — Sore throat with drooling, being unable to swallow, or a muffled voice

The throat, strep, or tonsils together with any one of: drooling, being unable to swallow ("can't swallow", "unable to swallow"), or a muffled or "hot potato" voice. "Hurts to swallow", "hard to swallow", "can't swallow without pain", "can't swallow pills", and a hoarse voice do not match.

### sore-throat-stiff-neck-fever — Sore throat with a stiff neck and fever

The throat, strep, or tonsils together with a stiff neck and a fever (the word, or a temperature of 100–109°F). All three have to be present.

### infant-high-fever — High fever in an infant

A fever, or a temperature of 100–119°F, in a child younger than 3 months (weeks or days old, or 0–2 months old), or next to the words newborn, neonate, or infant when that child is the one who is ill. "My baby has a fever" counts. "I am breastfeeding my baby and I have a fever" does not: the baby is not the patient, and the adult's fever is not an infant emergency. "My 6 week old has no fever" does not match. A fever in a 4-year-old does not match this rule (that age is the under-18 stop instead). This treats any fever under 3 months as the emergency, which is the usual threshold of 100.4°F, not only the word "high".

### under-18 — Patient reported age under 18

iSpry does not care for anyone under 18. The screen blocks when the text or the date of birth says the patient is under 18, including "I am 16", "4 year old", "6 week old", or a newborn, infant, or baby who is the person needing care ("my baby has a fever"). Age 18 is allowed. "I'm 5 feet 6 inches", "I am 1.7 meters tall", "I am 8 days into this cold", and "I am breastfeeding my baby" are not an age. "I am not 16, I am 42" does not match. The message says care stops, there is no charge, and to call 911 if a child needs emergency care. It does not pretend a routine pediatric complaint is a medical 911 by itself. If an infant also has a fever, the infant-fever rule adds the 911 instructions.

## Urgent — file the task at p1 and flag it

### glp1-mtc-men2 — Personal or family medullary thyroid cancer or MEN2

Medullary thyroid cancer, medullary thyroid carcinoma, MTC, MEN2, or multiple endocrine neoplasia. A family history counts. "No personal or family history of MTC or MEN2" does not match. This does not stop the chat. The physician sees it as p1 so a GLP-1 is not started past an absolute contraindication.

### glp1-pregnancy — Pregnancy, planning pregnancy, or breastfeeding

Pregnant, a pregnancy, trying to conceive, planning a pregnancy, or breastfeeding. This is the contraindication flag. If there is also bleeding or severe abdominal pain, the emergency rule above wins and the visit is not filed. "Pregnancy test was negative" and "I am not pregnant" do not match.

## Advisory — flag the task, do not force p1

### suicide-history — Past suicidal ideation

"History of" suicidal ideation or self-harm, when the sentence does not say it is happening now. Current ideation is the emergency rule, not this one.

### anaphylaxis-history — Past anaphylaxis

"History of" anaphylaxis when a reaction is not happening now.

### glp1-pancreatitis — Pancreatitis

The word pancreatitis. A past history counts. "No history of pancreatitis" does not match.

### glp1-gallbladder — Gallbladder disease

Gallbladder, gallstones, cholelithiasis, cholecystitis, or cholecystectomy.

### glp1-gastroparesis — Gastroparesis or delayed stomach emptying

Gastroparesis or delayed stomach emptying.

### eating-disorder — Eating disorder

Eating disorder, anorexia, bulimia, purging, or binge eating. The chat is not told to offer a weight-loss medicine. The task is flagged so the physician sees it.

## Where this runs

- `POST /api/spry` screens user messages before the model. An emergency returns canned 911/988 text and does not spend a model call. Urgent and advisory results do not stop the chat.
- `POST /api/handoff` screens the synopsis and the optional `intake_text` (the patient's lines from the browser). An emergency returns `code: "red_flag_emergency"` and does not write to Akute or Stripe. Urgent and advisory results are written onto the task as rule ids.
