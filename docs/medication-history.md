# Medication history on the physician's Akute task

When `AKUTE_MED_HISTORY=1`, filing an intake (`POST /api/handoff`) reads the patient's medications from Akute and appends a short labeled section to the Akute task the physician reviews. The section is inside that task only. It is not put in the physician email, the patient email, or a Supabase row. Resend has no BAA, so those emails stay free of drug names.

The flag defaults off. Leave it unset until Surescripts medication-history consent is turned on in Akute. See below.

## What Akute's public API supports

Sources: [Akute Customer API](https://developer.akutehealth.com/) (base `https://api.akutehealth.com/v1`, header `X-API-Key`) and [Request Surescripts Medication History via API](https://help.akutehealth.com/article/229-request-surescripts-medication-history-via-api) (updated September 3, 2025). The medications OpenAPI lists four reads and does not publish the medication object's fields.

| Call | What Akute says it does | What iSpry does |
| --- | --- | --- |
| `GET /v1/medications?patient_id=` | Search medications or list a patient's medications. Also accepts `external_patient_id`, `search_term`, `start_date`, `end_date`. | Called. This is the chart list already in Akute. |
| `GET /v1/medications/history/cached?patient_id=` | Previous Surescripts history the practice already requested. Also accepts `external_patient_id`. | Called. This is the external history when Akute already has it. |
| `GET /v1/medications/history?patient_id=` | Logs that the patient consented to a Surescripts medication-history request, starts that request, and does not return the list on this call. Surescripts can take up to 10 minutes. The list arrives on a `MedicationHistory` webhook (`event_type: request`). `data.medications` is `[]` when there is no history; otherwise it uses the same shape as `GET /medications`. Optional: `prescriber_user_id`, `start_date`, `end_date`. | Not called. A live pull would record consent and would not be back in time for this task. |
| `GET /v1/medications/select?dispensable_drug_id=` | Look up a dispensable drug. | Not called. |

A third-party description of `GET /medications` names the fields name, strength, directions, quantity, refills, status, diagnoses, and prescriber. iSpry reads a name (`name`, `medication_name`, `display_name`, `drug_name`, `medication`, or `title`), a strength when it is not already in the name (`strength`, `dosage`, `dose`), directions (`directions`, `sig`, `patient_directions`, `signature`), and `status`. Other fields, including prescriber and pharmacy, are dropped so the task stays short.

Cached history is read from an array or from `medications`, `data`, `results`, or `items`, including a wrapper whose rows each contain `medications`. A 200 with an empty list is "None on file." A non-200, a timeout, or a body that is not JSON is a failure.

## What the task shows

The new section is appended after the existing task text, including the deterministic red-flag rule-id line and the `Spry metadata (non-clinical): model …; prompt …; prompt_sha256 …` line. Those lines are not rewritten.

```
Medication history
Chart medications (Akute):
- lisinopril 10 mg — 1 tablet daily — active
External medication history (Surescripts, cached in Akute):
- atorvastatin 20 mg — 1 tablet nightly — filled
Patient-reported medications (intake synopsis):
- lisinopril 10 mg; metformin 500 mg
```

The patient-reported lines are copied only when the synopsis already has a `Medications:`, `Medicines:`, or `Meds:` label (optional "Current"). They are not removed from the synopsis bullets. "None" becomes "None reported." At most 12 medications are listed per source.

If both Akute reads fail, time out, or the patient id is not usable, the section is:

```
Medication history
Medication history unavailable — check chart
```

If only the external read fails, the chart list is kept and that same sentence is the external list. The task is still created. Each read waits at most `AKUTE_MED_HISTORY_TIMEOUT_MS` (default 4000, allowed range 500–15000). The two reads run together, so the wait is one timeout, not two. The visit-count call overlaps that wait.

The last-resort plain-text task (2,000 characters) keeps the red-flag line, the model/prompt line, and this section, and shortens the synopsis in between.

## Consent

Surescripts medication history is a query of fills reported by pharmacies. Akute's own article says `GET /v1/medications/history` is what logs that the patient consented to that query.

The iSpry telehealth consent (version 2026-11-13, `public/telehealth-consent.html`) does not mention Surescripts or an external medication-history query. The checkbox on handoff is not that consent.

Before setting the flag:

1. In Akute, turn on Surescripts medication history and the consent capture Akute requires for it. The practice physician does this in the Akute account. Do not set the flag first.
2. Have the practice consent cover a Surescripts medication-history query. The current telehealth page does not.
3. A live pull (`GET /v1/medications/history`) stays a manual step in the Akute chart until that consent is in place. This deploy does not start one, so it does not write a consent log by itself.
4. Do not point a Surescripts Medication History webhook at `https://ispry.ai/api/akute-webhook`. That route ignores those payloads, and the payloads contain drug names. Cached history is enough for the task when someone has already run a pull in Akute.

`GET /api/health` reports `akute_med_history` as true or false. It does not return medication names.

## Env vars

Set these in the Vercel project (Production, and Preview only if you mean to test there). Do not commit the values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `AKUTE_MED_HISTORY` | No | Set to exactly `1` to read medications during handoff. Anything else, including unset, is off. |
| `AKUTE_MED_HISTORY_TIMEOUT_MS` | No | Per-read timeout in milliseconds. Default 4000. Values outside 500–15000 use 4000. |
| `AKUTE_API_KEY` | Yes, already | Same key as the rest of the Akute handoff. |
| `AKUTE_BASE_URL` | No, already | Default `https://api.akutehealth.com/v1`. |

No new Supabase migration. No new webhook.
