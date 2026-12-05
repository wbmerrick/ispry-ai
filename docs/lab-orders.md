# Physician lab orders

A signed-in physician orders one curated blood panel for a recorded visit. Akute sends the order to the lab. When a result webhook arrives, iSpry marks that order results-available and emails the patient that a message is waiting in the portal. The email has no panel name, no lab value, and no diagnosis. Resend has no BAA.

Akute documents this flow in [Ordering Labs via API](https://help.akutehealth.com/article/196-ordering-labs-via-api) (updated September 3, 2025) and [Supported Webhooks](https://help.akutehealth.com/article/212-supported-webhooks). The Customer API base is `https://api.akutehealth.com/v1` ([developer.akutehealth.com](https://developer.akutehealth.com/)). Staging is `https://api.staging.akutehealth.com/v1`.

## What Akute supports

Lab ordering is a real Akute API, not a workaround.

| Step | Akute API | What iSpry does |
| --- | --- | --- |
| Find a test | `GET /v1/procedures` | Not called on each order. Paste the procedure objects into config once. |
| Place the order | `POST /v1/orders` | Called when the physician picks a panel. |
| Order accepted, still being checked with the lab | `202` and `{ "request_id" }` | Stored as `pending`. |
| Order created | `201` and `{ "id" }` | Stored as `ordered`. |
| Order request update | Order Requests webhook, `requested` → `confirmed` or failed | Updates the row. A failure reason from Akute is not stored. |
| Order created later | Orders webhook, create | Saves the order id. |
| Results | Diagnostic Reports webhook, create and update. Also `GET /v1/diagnosticreport`. | A preliminary, final, amended, corrected, appended, or partial report marks `results_available` and sends the portal email. |
| Result PDF and individual values | `GET /v1/orders/:id`, `GET /v1/documents/:id`, `GET /v1/observations` | Not called. Values stay in Akute. |

`POST /v1/orders` requires `procedures`, and the article also requires `billing_type`, `delivery_option` (`electronic` only), `ordering_user_id`, `performer_organization_id`, and `account_number`. `patient_id` is the Akute patient. `diagnoses` is an optional list of ICD-10 codes. A third-party OpenAPI summary lists `procedures` as strings; the article's example is an array of `{ system, code, display }` objects. iSpry sends that object shape.

Akute limits these lab calls to 5 concurrent requests per practice. This route places one order per click.

The article's staging performer ids:

- Labcorp test organization: `f-e20f61500ba128d340068ff6`
- TestingLab (orders can return results): `f-4f0235627ac2d59b49e5575c`
- Quest: not available for electronic ordering in staging

Production Quest and Labcorp performer ids, and the lab account number, come from Akute support. They are not hardcoded.

Some orders fail because the lab connection is down, or because procedures in one order need different specimen types. CMP, a lipid panel, A1c, TSH, and CBC are separate orders so a serum panel is not bundled with a different specimen. The physician orders one panel at a time.

Critical results (`interpretation_code` `HH` or `LL`) are not a different email. That would put health information in Resend. The physician sees the critical flag in Akute. The patient still gets only the portal sentence.

## Who can order

`POST /api/lab-orders` with:

```json
{ "request_id": "<ispry_requests uuid>", "panel_id": "cmp", "partner": "labcorp" }
```

`panel_id` is one of `cmp`, `lipid`, `a1c`, `tsh`, `cbc`. `partner` is `quest`, `labcorp`, or `testing`. Omit `partner` when only one lab is configured. Any other field, including a diagnosis, a note, or a procedure list, is ignored.

The caller must be a confirmed Supabase session, and one of:

- `app_metadata.role` is `physician` or `admin`, or
- the confirmed email is listed in `PHYSICIAN_EMAILS`.

Anyone else gets `403`. A missing session gets `401`. The browser must send an allowlisted `Origin`, the same rule as `/api/review`.

The request id is the visit row from `GET /api/review`. The order is refused when that visit was marked ineligible. The Akute patient id on the row is used. If the row has none, the server looks the patient up by the account email already stored on the visit. The email is not sent to Akute on the order call.

`GET /api/lab-orders` returns the five panels, which configured partners have procedure codes for each one, and the latest orders: id, request id, panel id, partner, status, and Akute ids. It does not return the patient email or the procedure display text. `GET /api/lab-orders?check=1` is a public probe of booleans only.

A second order for the same visit, panel, and partner returns the open row and does not call Akute again. A failed or cancelled order can be placed again. Two clicks at once return `409` `in_progress`. A row left in `submitting` stays there: Akute may already have accepted the order, so a later click does not place a second one. If the status could not be saved after Akute accepted, the response is `503` `order_unconfirmed`. Check the chart before treating that panel as unordered.

`ordering_user_id` is `AKUTE_USER_ID`. Akute requires that user to be a clinician with an NPI on the Akute profile. Do not put the physician's name, license, NPI, or PLLC on a public page or in this repo.

## Env vars

Set these in the Vercel project (Production, and Preview if you exercise a preview deployment). Do not commit the values.

| Variable | Required | Purpose |
| --- | --- | --- |
| `AKUTE_API_KEY` | Yes | Already used. Akute Settings → Developer. |
| `AKUTE_USER_ID` | Yes | Already used. Sent as `ordering_user_id`. |
| `AKUTE_BASE_URL` | No | Already used. Default `https://api.akutehealth.com/v1`. Point Preview at staging when you test orders. |
| `AKUTE_LAB_PARTNER` | Yes, for one lab | `quest`, `labcorp`, or `testing`. |
| `AKUTE_LAB_PERFORMER_ID` | Yes | `performer_organization_id` from Akute for that lab. |
| `AKUTE_LAB_ACCOUNT` | Yes | The practice account number with that lab. Letters, digits, and hyphens only. |
| `AKUTE_LAB_PANELS` | Yes | JSON object of panel id → procedure array. See below. |
| `AKUTE_LAB_BILLING` | No | `patient` (default; the lab bills the patient), `client` (the lab bills the practice), or `third_party` (insurance). iSpry does not bill Medicare. Leave this unset unless the lab account is insurance. |
| `AKUTE_LAB_DIAGNOSES` | No | Comma-separated ICD-10 codes added to every order, for labs that reject an order without one. Not taken from the physician's request. Not stored. Not emailed. A code that is not ICD-10 shape turns ordering off until it is fixed. |
| `AKUTE_LAB_CONFIG` | No | One JSON object instead of the flat vars, when both Quest and Labcorp are connected. If this is set, the flat lab vars are ignored. |
| `AKUTE_WEBHOOK_SECRET` | Yes, for results | Already used by `/api/akute-webhook`. |
| `AKUTE_LAB_WEBHOOK_SECRET` | No | Only if the lab webhooks use a different secret than tasks and medications. |
| `RESEND_API_KEY` and `NOTIFY_FROM` | Yes, to email | Already used. The result mail uses these. It does not use `NOTIFY_TO`. |
| `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` | Yes, to record the order | Already used. |
| `PHYSICIAN_EMAILS` | Yes, unless the role is set | Already used by `/api/review`. |

`GET /api/health` reports `lab_orders` true only when the API key, the user id, and at least one panel with a performer and account are set. It does not return those values.

### Panel JSON

Easiest way: sign in as the physician, open `/ops.html`, and use **Lab codes**. Enter the performer id from Akute support (or leave it blank to use `AKUTE_LAB_PERFORMER_ID`) and press **Find lab codes**. The server searches Akute's catalog (`GET /v1/procedures`) for each panel with `AKUTE_API_KEY`, so the key never reaches the browser. Pick one code per test and copy the generated JSON into `AKUTE_LAB_PANELS`. It is read-only and places no order. The route is `GET /api/ops?check=lab_codes[&performer=f-…]`, physician-only, and returns catalog entries (system, code, display) only. Entries that `POST /api/lab-orders` would refuse are left out.

By hand: search once per lab, then paste the objects Akute returns. Example for the staging Labcorp organization (this code is theirs, for the shape; replace it with the procedures for the production performer id):

```bash
curl -sS -H "X-API-Key: $AKUTE_API_KEY" \
  "https://api.staging.akutehealth.com/v1/procedures?query=cmp&performer_organization_id=f-e20f61500ba128d340068ff6&limit=10"
```

`AKUTE_LAB_PANELS`:

```json
{
  "cmp": [{ "system": "urn:uuid:f:e90f6150fc112badf159be4f", "code": "19115", "display": "COMPREHENSIVE METABOLIC PANEL W/O ALT AND eGFR" }],
  "lipid": [{ "system": "urn:uuid:REPLACE", "code": "REPLACE", "display": "LIPID PANEL" }],
  "a1c": [{ "system": "urn:uuid:REPLACE", "code": "REPLACE", "display": "HEMOGLOBIN A1C" }],
  "tsh": [{ "system": "urn:uuid:REPLACE", "code": "REPLACE", "display": "TSH" }],
  "cbc": [{ "system": "urn:uuid:REPLACE", "code": "REPLACE", "display": "CBC" }]
}
```

Each procedure needs `system`, `code`, and `display` from that search. A panel that is missing, or that has a procedure Akute did not return, is refused. The display text is sent to Akute only. It is not stored and not emailed.

Quest and Labcorp use different codes. Do not reuse a Labcorp code for Quest.

Both labs in one variable (`AKUTE_LAB_CONFIG`):

```json
{
  "billing_type": "patient",
  "partners": {
    "labcorp": {
      "performer_organization_id": "FROM_AKUTE",
      "account_number": "YOUR_LAB_ACCOUNT",
      "panels": { "cmp": [], "lipid": [], "a1c": [], "tsh": [], "cbc": [] }
    },
    "quest": {
      "performer_organization_id": "FROM_AKUTE",
      "account_number": "YOUR_LAB_ACCOUNT",
      "panels": {}
    }
  }
}
```

Fill `panels` the same way. An empty array does not enable that panel.

## Webhooks

In Akute: Settings → Developer → Notifications. Point these at `https://ispry.ai/api/akute-webhook`:

1. Diagnostic Reports — create and update. This is the result mail.
2. Order Requests — update. This moves `pending` to `confirmed` or `failed`.
3. Orders — create. This stores the order id if the original call only returned a request id.

The signature header is `x-akute-signature` (`t=<unix>,v1=<hex>`), HMAC-SHA256 over `${timestamp}.${rawBody}`, same as the task and medication webhooks. Use the existing `AKUTE_WEBHOOK_SECRET`, or set `AKUTE_LAB_WEBHOOK_SECRET` when Akute shows a different secret for these subscriptions.

The handler keeps the Akute patient id, order id, request id, report id, and a status. It drops interpretation text, result numbers, and error sentences. A result is applied when its Akute order id matches a row, or when its order-request id matches a row that does not already have a different order id. A report that names some other order is ignored, even when that patient has only one tracked order, and it does not replace the stored order id. A report with neither id is applied only when the patient has exactly one open order. Otherwise nothing is emailed. The result is still in Akute.

The patient email is:

> A message is waiting in your portal.

It links to the [Akute patient portal](https://portal.akutehealth.com/login) and to [My care](https://ispry.ai/member.html). One email per order. A later final report does not send a second one. Share the result in the portal the same way as a visit note: the patient sees it there, not in the email. See [`docs/care-followup.md`](care-followup.md).

## Migration

Run `supabase/migrations/20261129010000_ispry_lab_orders.sql` once in the Supabase SQL editor for project `jodcpflzbmhnnivtwghw`, after `20261128180000_ispry_refunds.sql` (it references `ispry_requests`). It does not change the care-followup or visit-authorization checks.

1. Open the [SQL editor](https://supabase.com/dashboard/project/jodcpflzbmhnnivtwghw/sql/new).
2. Paste the migration file and run it.
3. Confirm `public.ispry_lab_orders` exists, RLS is enabled, and `anon` / `authenticated` have no privileges and no policies. `service_role` can select, insert, and update.

Apply this before the deploy that accepts orders. Until the table exists, the physician route returns `503` and a result webhook is ignored instead of retried.

The statements are safe to run again. Service role bypasses RLS. Do not add a browser policy on this table.

## Manual check

1. `GET /api/lab-orders?check=1` shows `lab_configured: true` and does not show the account number or a procedure code.
2. Sign in as the physician. `POST /api/lab-orders` with a real request id and `panel_id: "cmp"`. Akute should show the order. The response has an order id or a request id and does not include the patient email.
3. Send a signed Diagnostic Reports webhook (or use TestingLab in staging, which returns results). The row becomes `results_available`. The patient receives one email. The message says a message is waiting in the portal and does not name the panel.
4. Post the same panel again. The response is the existing order and Akute is not called a second time.
