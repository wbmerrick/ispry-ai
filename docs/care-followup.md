# Visit questions, check-in reminders, visit summaries, and receipts

Four patient features. Email through Resend stays PHI-free: a fixed sentence plus a link. No symptom, medication name, diagnosis, or visit-note text is put in an email or in these tables.

## One-time visit question

Members already send a refill, follow-up, or question from My care. A patient who paid for a one-time visit and does not have an active membership can send **one kind of message**: a question about that visit.

The window is `VISIT_FOLLOWUP_DAYS` (default 7, whole days from 1 to 90). It starts when the $75 visit is captured (`ispry_requests.capture_status` is `captured`, or unset on an older charge that was collected at checkout). An authorization that is still open, canceled, or expired does not open the window. If that visit was later marked reviewed in the review queue, the window is that many days after the later of the payment and the review, so a slow review does not use up the follow-up time. A visit that was refunded in full (`refund_status = succeeded`) or marked ineligible does not open a window. Only the latest qualifying visit counts.

`POST /api/member` with `kind: "question"` creates an Akute task when the window is open. Refill and follow-up still require an active or trialing membership. The route is signed-in only (confirmed Supabase email). The same rate limit as other member requests applies: 5 posts per 10 minutes per IP. Turnstile runs when `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` are both set; if either is unset, the check is skipped, same as the rest of the site. The question text is written only on the Akute task. The physician email says a visit question is waiting and does not include the question.

My care shows the question form while the window is open and says when it closes. After it closes, the page points back to a $75 visit or membership.

## Check-in reminders

`GET /api/refill-reminder` runs from the Vercel cron in `vercel.json` once a day at 14:00 UTC (`0 14 * * *`), which is morning in Tennessee. A daily schedule works on a Hobby plan. It uses the same `CRON_SECRET` bearer check as `/api/stale-queue`. Until that secret is set, the route returns 503.

A reminder is sent only when all of these are true:

- The patient opted in on My care (`ispry_care_prefs.refill_opt_in`). The default is off.
- A due date is today or yesterday in America/Chicago, and that row has not been reminded yet. Older dates are left alone so the first deploy does not mail a backlog.
- The email is the fixed check-in sentence, a link to My care, and an opt-out link. It does not name a medication.

The due date is stored on `ispry_refill_due` with no drug name. It is set in one of two ways:

1. **Medication webhook.** On a medication update whose status is sent, verified, or filled, a `days_supply` value that is an integer from 1 to 365 is added to a `YYYY-MM-DD` date on the payload (`written_date`, `date_written`, `effective_date`, or `start_date`). If none of those is a date, the event time is used. The drug name, sig, and quantity are ignored and not stored. The external key is `med:<akute medication id>`.
2. **Completed refill task.** When the physician completes an iSpry task that was filed as a member refill, and that patient has no days-supply row, the due date is the completion time plus `REFILL_INTERVAL_DAYS` (default 30, whole days from 7 to 180). The external key is `task:<akute task id>`. If a days-supply date arrives later and is further out, that unsent task date moves to the days-supply date so the check-in is not early.

The account email comes from the review-queue row already stored for that patient, not from the webhook body. If Akute sends a medication event before any iSpry request exists for that patient, no due date is stored.

The opt-out link is `https://ispry.ai/api/refill-opt-out?token=` plus 64 hex characters. The token is not an email address. Opening it turns check-in email off. The page does not show the address. My care has the same checkbox. Opting in again turns mail back on; the same link still opts out.

A failed send clears the claim so the next day's run can try yesterday's date once.

## Visit summary notice

When the physician marks an intake or a paid one-time visit **completed** in Akute (the task-update webhook), the patient gets a PHI-free email: the visit summary is ready in the [Akute patient portal](https://portal.akutehealth.com/login) and in [My care](https://ispry.ai/member.html). Submitting the intake does not send that email. Filing the intake sends only "we received your request." A prescription update does not send it. If that update already marked the request reviewed, completing the task afterward still sends the summary once. The note text is not in either email. Member refills and visit questions still get the existing "your physician has reviewed your request" email only, and only after the task is completed.

### Sharing the note in the portal

Akute shows a note in the patient portal only after it is **signed** and the sections the patient should see are marked **Viewable by patient**. Sections that are not marked that way are hidden. If no section is viewable, the patient sees no note. Template defaults can mark the plan sections viewable so it does not depend on remembering after every visit.

Sources: [Patient portal overview](https://help.akutehealth.com/article/100-patient-portal-overview), [Viewing notes in the patient portal](https://help.akutehealth.com/article/281-viewing-notes-in-the-patient-portal), [Template best practices](https://help.akutehealth.com/article/218-template-best-practices).

The public Customer API (`https://api.akutehealth.com/v1`, [developer.akutehealth.com](https://developer.akutehealth.com/)) documents patients, tasks, medications, appointments, and webhooks. Notes have create and update webhooks. This app does not subscribe to Notes webhooks, because those payloads are the clinical note. There is no task-API field this repo uses that publishes note sections to the portal, and this repo does not create or sign notes. iSpry only creates tasks.

Do this in Akute when the visit is finished:

1. Write the visit note.
2. Mark the sections the patient should see as Viewable by patient.
3. Sign the note.
4. Mark the iSpry intake task (or the one-time visit task) **completed**. That completion sends the summary email. Completing the task before the note is shared means the email can arrive before the portal shows the note, so complete the task after the note is signed and marked viewable.

Do not point a Notes webhook at `https://ispry.ai/api/akute-webhook`.

## HSA/FSA receipts

My care lists captured Stripe invoices and one-time charges for the signed-in email and downloads a printable HTML receipt. An uncaptured card authorization is not a receipt. The browser sends the session token; a plain link would not. Use the browser print dialog to save a PDF.

Each receipt includes the practice name **iSpry**, the amount, the date (America/Chicago), the service line **Telehealth medical visit**, and the charge type (one-time visit or membership). The tax ID and NPI are included only when `PRACTICE_TAX_ID` and `PRACTICE_NPI` are set and match an ID shape (EIN `12-3456789` or 9 digits, NPI 10 digits). They are not hardcoded. A value that does not match that shape is omitted. Stripe's own description, line text, and metadata are not copied, so a drug name placed on a Stripe object cannot land on the receipt. The page says eligibility for an HSA or FSA depends on the patient's plan.

`GET /api/receipt` returns the list. `GET /api/receipt?id=in_…` or `ch_…` returns the HTML file. Both require a confirmed session. An id that belongs to a different Stripe customer is a 404. The Stripe restricted key needs Customers, Invoices, and Charges read.

## Env vars

Set these in the Vercel project (Production). Do not commit the values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `VISIT_FOLLOWUP_DAYS` | No | Days a one-time patient can send a question after the visit. Default 7. Whole days from 1 to 90. Anything else uses 7. |
| `REFILL_INTERVAL_DAYS` | No | Days after a completed refill task when no days-supply date exists. Default 30. Whole days from 7 to 180. |
| `PRACTICE_TAX_ID` | No | EIN on receipts, only if it matches `##-#######` or 9 digits. |
| `PRACTICE_NPI` | No | 10-digit practice NPI on receipts. A non-matching value is omitted. |
| `CRON_SECRET` | Yes, for the daily cron | Already used by `/api/stale-queue`. Same bearer token. |
| `RESEND_API_KEY` | Yes, to send | Already used. Check-in and summary mail use this and `NOTIFY_FROM`. |
| `NOTIFY_FROM` | Recommended | Already used. |
| `SUPABASE_URL` | Yes, to remember state | Already used. |
| `SUPABASE_SERVICE_ROLE_KEY` | Yes, to remember state | Already used. Without it, the question window stays closed and no reminder is stored. |
| `TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY` | No | Already used. Both must be set or the visit-question check is skipped. |
| `STRIPE_SECRET_KEY` | Yes, for receipts | Already used. Needs read on Customers, Invoices, and Charges. |
| `AKUTE_WEBHOOK_SECRET` | Yes, for summary mail and days-supply dates | Already used by `/api/akute-webhook`. |

`GET /api/health` reports `practice_tax_id` and `practice_npi` as booleans. It does not return the values.

The Vercel firewall rate limit of 60 requests per minute per IP on `/api/*` does not need a change. Do not add the cron or the opt-out path to the uptime probe.

## Migration

Run `supabase/migrations/20261128220000_ispry_care_followup.sql` once in the Supabase SQL editor for project `jodcpflzbmhnnivtwghw`, after the review-queue migration and after `20261128210000_ispry_visit_authorization.sql` if that file is applied too. The two files change different checks. This one recreates the review-queue source check and the status-notice checks with every value they already allow, plus `visit_question` and `summary`. It does not change the visit-authorization checks on `ispry_requests`.

1. Open the [SQL editor](https://supabase.com/dashboard/project/jodcpflzbmhnnivtwghw/sql/new).
2. Paste the migration file and run it.
3. Confirm `public.ispry_task_meta`, `public.ispry_care_prefs`, and `public.ispry_refill_due` exist, RLS is enabled, and `anon` / `authenticated` have no privileges and no policies.
4. Confirm `ispry_review_queue` accepts source `visit_question` and `ispry_status_notices` accepts kind `summary`.

Apply this migration before the deploy that sends the summary email. Until the notice constraint allows `summary`, a completed-visit webhook retries instead of dropping the email.

The statements are safe to run again. Service role bypasses RLS. Do not add a browser policy on these tables.

## Manual check

1. Pay a one-time visit, sign in on My care, and send a question. It should land as an Akute task. A refill from that same signed-out-of-membership account should be refused. Eight days after the visit, with no later review, the question form should be gone.
2. Opt in to the check-in email. Complete a refill task, or send a medication webhook that includes `days_supply` and no reliance on the drug name. The next daily cron sends one email with an opt-out link and no medication name. Opening the link turns the checkbox off. A second cron does not send again for that date.
3. Sign the visit note, mark the sections Viewable by patient, then complete the iSpry task. The patient gets the summary email. The message has the portal link and no note text.
4. From My care, download a receipt. It shows iSpry, the amount, the date, and Telehealth medical visit. Tax ID and NPI appear only after those env vars are set. A signed-out request is refused.
