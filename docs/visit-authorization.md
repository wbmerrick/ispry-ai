# $49 visit authorization

A one-time visit places a card hold. iSpry charges the $49 only after the physician accepts the request. If the request is ineligible before that charge, the hold is released and the patient is not charged. If the fee was already captured, the existing refund path still runs.

Membership stays on the $100 Payment Link. It is not part of this flow.

## What the patient does

After intake is filed, the server creates a Stripe Checkout Session (`mode=payment`, `payment_intent_data[capture_method]=manual`, card only). The session id is idempotent: `visit-checkout-<request uuid>`. Stripe metadata is `ispry_plan=visit` and `ispry_capture=manual`. The condition is not sent.

`checkout.session.completed` with `payment_status=unpaid` stores `ispry_requests.capture_status=authorized` and `capture_expires_at` about 7 days out. The Akute task says the visit is authorized, not paid. The patient email says the card is authorized and is charged only after the physician accepts. It still includes the ineligible-refund sentence.

A Checkout Session that arrives already `paid` (the Payment Link fallback) is stored as `captured` and keeps the old "payment received" task and email.

## Accept

Either of these captures the PaymentIntent:

- `POST /api/review` with `{ "id": "<uuid>", "decision": "accepted" }`
- the Akute task webhook when the physician marks the iSpry task completed

The capture call uses `Idempotency-Key: visit-capture-<request uuid>`. A second accept, or a completed task after the review call, does not capture again. A membership row is marked accepted and Stripe is not called.

If more than one open authorization matches the completed task, none are captured. The physician gets a count-only email and uses the review list.

## Ineligible

`POST /api/review` with `decision: "ineligible"`:

- `authorized` or `expired`: cancel the PaymentIntent (`Idempotency-Key: visit-void-<request uuid>`). The patient email says the authorization was released and they were not charged.
- already `captured`, or Stripe reports the hold was captured: the existing refund (`Idempotency-Key: ineligible-refund-<request uuid>`).
- already canceled: no second Stripe call.

A membership visit is still flagged and the $100 is not refunded. See [`ineligible-refunds.md`](ineligible-refunds.md).

## Expiry

Card authorizations last about 7 days. `GET /api/stale-queue` still sends the usual waiting-review count. It also sends one escalation email when any unreviewed authorization expires within 24 hours. The email is a count. It does not name the patient. Each authorization is claimed once (`expiry_alerted_at`). A failed send clears the claim. After the expiry time, the row becomes `expired`.

## Fallback

Authorization is attempted first. If the Checkout Session cannot be created — a Stripe permission or authentication error, the capture columns or `ispry_requests` table missing, or any other error — the patient is sent to the immediate-capture Payment Link in `STRIPE_VISIT_URL`. The server logs a short code and sends one physician email per code per 15 minutes. That email has no patient detail.

Keep `STRIPE_VISIT_URL` set to the $49 one-time Payment Link even when authorization is the default. It is the safety net. `STRIPE_VISIT_USE_PAYMENT_LINK=1` skips authorization and uses that link every time.

Capture and void do not call Stripe when those columns are missing. A stored charge can still be refunded. An accept returns `capture_unavailable` instead of failing the review.

| Variable | Default | Purpose |
| --- | --- | --- |
| `STRIPE_VISIT_USE_PAYMENT_LINK` | off | Set to `1` to always use the immediate-capture Payment Link. |
| `STRIPE_VISIT_URL` | unset | $49 Payment Link. Automatic fallback when authorization cannot start, and the only visit URL when the flag is on. Do not point it at the $100 membership link. |
| `STRIPE_VISIT_PRICE_ID` | unset | Optional `price_...` for the $49 one-time price. When unset, Checkout sends an inline $49 price named "iSpry one-time visit". |
| `STRIPE_SECRET_KEY` | required for the new flow | Restricted key. Needs Checkout Sessions: Write, PaymentIntents: Write, and the existing Refunds: Write. |

`GET /api/checkout` returns `visit_mode` of `authorize`, `payment_link`, or `unconfigured`. `visit_url` is set only when the flag is on. The Payment Link is still used after intake when authorization cannot start.

## Stripe settings

On the existing restricted key:

1. Checkout Sessions: Write.
2. PaymentIntents: Write (capture and cancel).
3. Refunds: Write (already required for an ineligible captured visit).

On the existing webhook endpoint `https://ispry.ai/api/stripe-webhook`, keep `checkout.session.completed`. Also send `payment_intent.succeeded` and `payment_intent.canceled`. Those two only update `capture_status` when metadata `ispry_plan` is `visit`. They do not open a second Akute task. A membership PaymentIntent is ignored.

Create a one-time Price for $49 (USD) if you want a single product in the Dashboard, and set `STRIPE_VISIT_PRICE_ID` to that price id. The inline price works without it.

Do not turn on `STRIPE_VISIT_USE_PAYMENT_LINK` unless you intend to charge the $49 at checkout every time. Leave the Payment Link URL set either way. Public pages say the card is authorized and charged only after the physician accepts. A fallback checkout charges at Stripe instead, and the return screen says the visit was paid.

## Migration

Run `supabase/migrations/20261128210000_ispry_visit_authorization.sql` in the Supabase SQL editor for project `jodcpflzbmhnnivtwghw` before relying on this flow. It is safe to re-run.

It adds capture columns on `ispry_requests` (`authorized`, `captured`, `canceled`, `expired`), allows decision `accepted`, and creates `ispry_ops_events` for alert counts. RLS stays on. `anon` and `authenticated` have no grants and no policies.

Until that migration has run, a paid visit can still file the Akute task, and the physician is emailed when the refund row cannot be stored.
