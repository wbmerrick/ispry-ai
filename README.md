# iSpry.ai

Physician-led telehealth landing site + Spry AI intake for Tennessee.

## Live

- Production: https://ispry.ai (Vercel project `ispry-ai`, production branch `cursor/ispry-ai-site`)
- The same branch can also run on Cloudflare Workers. `vercel.json` stays the Vercel config. Checklist: [`docs/cloudflare-deploy.md`](docs/cloudflare-deploy.md).
- The same branch can also run on AWS (S3, CloudFront, and Lambda). `vercel.json` stays the source for redirects, headers, and cron schedules. Checklist: [`docs/aws-deploy.md`](docs/aws-deploy.md). Vercel and Cloudflare are unchanged.

## Stack

- Static site in `public/`
- Unknown paths serve `public/404.html` with HTTP 404 (same header and footer as the other pages, `noindex`). `vercel.json` sets `cleanUrls` to false so `/privacy.html` and the rest keep their `.html` links. Vercel uses `404.html` in `outputDirectory` (`public/`) for a path that matches neither a static file nor an `api/` function. Do not add a catch-all rewrite to that file — a rewrite would return 200.
- `api/spry.js` — streaming intake via Vercel AI Gateway (stateless; no chat storage; no Cloudflare Workers AI fallback)
- Client-side emergency keyword screen (911 / 988) before the model runs
- Tap-to-answer: Spry asks one question per message and ends it with `[OPTIONS: a | b]` (tap one, sends at once) or `[CHECK: a | b | c]` (tap all that apply, then Send; the site adds "None of these", which clears the other chips and does not send by itself). `public/home.js` strips the token from the bubble, speech and chart text and renders the buttons; typing and voice still work
- Typed Ask Spry chat with composer docked under the conversation thread
- Optional tap-to-talk (tap once to listen, tap again to send). Spry replies via Gateway TTS (`api/speak.js`; Google/OpenAI primary, optional direct Grok). Spoken replies start off; the speaker button turns them on and remembers that choice in this browser. Spoken text is not sent to Cloudflare. Listening is never auto-restarted, and unexpected mic ends do not auto-send. The conversation for this tab is kept in `sessionStorage` so a reload can restore it. That copy is redacted (no email, phone, date of birth, street address, or name) and is not sent anywhere.
- iSpry account gate (`public/account.js` + `api/auth-config.js`) via Supabase email+password (`ispry_profiles`), with magic-link fallback. Account creation is required before Ask Spry. Spry’s synopsis / differential impression is filed to Akute for the physician at handoff. Education chat stays in the browser for the visit; profile can resume on return.

## Pricing (shown on site)

- One-time visit: $75 for a single problem. It does not renew. Patients can upgrade to membership later.
- Membership: $125 / month, up to 3 visits / month, up to 3 problems / visit
- A Tennessee-licensed physician (DO) · (731) 415-0724
- your iSpry physician reviews requests 24/7, including nights, weekends, and holidays
- Does not enroll Medicare beneficiaries and does not bill Medicare
- Offers physician-led weight loss; the physician may prescribe a GLP-1 when appropriate (medication billed separately by the pharmacy)
The $75 visit authorizes the card and charges it only after the physician accepts the request. The server creates a Stripe Checkout Session with `capture_method=manual`. If that session cannot be created, intake falls back to the immediate-capture Payment Link in `STRIPE_VISIT_URL` (must be `https://buy.stripe.com/...`) and emails the physician once per error. Set `STRIPE_VISIT_USE_PAYMENT_LINK=1` to use that link every time. Do not point it at the $125 membership link. Setup: [`docs/visit-authorization.md`](docs/visit-authorization.md).

## Required for AI

Top up AI Gateway credits in the Vercel team (the practice account). Free tier blocks the Claude models Spry uses.

Spry chat calls only Vercel AI Gateway (`AI_GATEWAY_API_KEY`, or `VERCEL_OIDC_TOKEN` when the deployment provides it). It does not fall back to Cloudflare Workers AI. Cloudflare signs a HIPAA BAA only on Enterprise, so a request that can contain patient text is never sent to a Cloudflare model. Spoken replies use the same gateway. Direct Grok speech runs only when `XAI_API_KEY` or `GROK_API_KEY` is set, and that path is not Cloudflare.

If the gateway fails, `/api/spry` returns HTTP 502 with `error: "spry_unavailable"` and a short message: Spry is briefly unavailable, the patient can still submit their request or call (731) 415-0724, and 911 is for an emergency. The server log is the model name and a status code. The visit text is not written to the log or the ops email.

`SPRY_CLOUDFLARE_FALLBACK` defaults to off and is ignored. Setting it does not enable a Cloudflare model. These env vars are unused and can be removed from the Vercel project:

| Variable | What to do |
| --- | --- |
| `CLOUDFLARE_API_TOKEN` | Delete. Was the Workers AI token. |
| `CF_API_TOKEN` | Delete. Alternate name for the same token. |
| `CF_ACCOUNT_ID` | Delete. Was the Workers AI account id. |
| `SPRY_CLOUDFLARE_FALLBACK` | Delete if present. Ignored; fallback stays off. |

Turnstile (`TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY`) is a separate bot check and does not receive chat text. The page Content-Security-Policy still allows `challenges.cloudflare.com` for that widget. It does not list a Cloudflare AI host.

## Fast-track pathways

1. Patient taps a PROBLEM button and completes the 3-question contraindication screen.
2. iSpry account (name, email, password, age, sex, in Tennessee) — email+password when Supabase is available (magic-link fallback); browser-local fallback otherwise.
3. Attention returns to Ask Spry. Spry takes a focused history for the chosen problem (`[PATHWAY_INTAKE]`), gives a `[SYNOPSIS]` naming the most likely problem (which may differ from the one clicked), then educates and ends with `[MEMBER]`.
4. **Become a member** files problem + education + identifiers to Akute (`api/handoff.js` with `after: "pay"`).
5. Patient continues to Stripe Checkout for membership payment. The checkout URL carries `client_reference_id` = the Akute patient id and `prefilled_email`; the condition is never sent to Stripe.
6. Physician reviews and sends Rx when appropriate.

Join / pricing CTAs open the Stripe Payment Link directly:

`https://buy.stripe.com/9B65kF3CQ7P65PR51X7Zu05`

`GET /api/checkout` returns that URL plus the customer-portal login link. `STRIPE_CHECKOUT_URL` / `STRIPE_PORTAL_URL` may override them but must stay on `buy.stripe.com`, `checkout.stripe.com` or `billing.stripe.com`; anything else is ignored.

After payment Stripe returns the patient to `https://ispry.ai/?welcome=1`. That banner is shown only when this browser tab started the Stripe checkout (a `sessionStorage` flag set on the way out). A shared or typed `?welcome=1` link does not show membership or visit confirmation, and the query is removed from the address bar. The header Sign out chip stays hidden until an account session exists; a leftover local profile is cleared when Supabase reports no session.

## iSpry account (Supabase)

- Table: `public.ispry_profiles` (RLS: user can read/write own row). Schema lives in `supabase/migrations/20261023120000_ispry_profiles.sql`.
- Auth: email + password (`signUp` / `signInWithPassword`). Header **Sign in** opens the password form; create is available from the modal toggle. Optional magic-link fallback (`signInWithOtp`) for returning patients. Passwords are never written to `localStorage`.
- Recovery (sign-in modal): **Forgot password?** uses `resetPasswordForEmail` then a set-new-password step on the recovery redirect (`type=recovery`). **Forgot email?** clarifies there is no separate username (email is the login) and can send an enumeration-safe magic-link reminder to an address they try.
- When Supabase requires email confirmation, signup stashes profile fields, shows a confirm step, and **Resend** uses `auth.resend({ type: "signup" })` (not a magic link). After confirm, the patient signs in with the same password (or opens the confirmation link on this site).
- `GET /api/auth-config` returns `supabase_url` + anon key (override with `SUPABASE_URL` / `SUPABASE_ANON_KEY`).
- In the Supabase dashboard (Authentication → URL configuration): set **Site URL** to `https://ispry.ai` and add redirect allowlist entries for `https://ispry.ai/**` and local preview origins. If Site URL stays on `http://localhost:3000`, confirmation and magic links open a dead local page. Failed redirects surface `#error` / `error_description` in the account modal instead of failing silently.
- Education transcripts are **not** stored server-side; pending pathway id is held in `sessionStorage` so education can resume after login in the same browser visit.

## Member home (`/member.html` + `api/member.js`)

Signed-in page for patients, linked as **My care** from the header chip and footer. Signed-out visitors are sent to `/?member=1`, which opens Sign in and returns them.

- `GET /api/member` needs the Supabase session token (`Authorization: Bearer …`). The server verifies it with Supabase and uses only the confirmed email. Membership comes from `ispry_memberships` when that row is under 6 hours old, otherwise from a live Stripe subscription lookup. This month's Akute appointment count is compared with `VISIT_CAP`. The browser never supplies an email or id. `?scope=benefits` returns only the membership bit (used by the chat pay fork).
- `POST /api/member` files a refill, follow-up, or question as an Akute **task** when the membership is `active` or `trialing` (a cancel-at-period-end subscription still counts until Stripe marks it ended). Anything else — `past_due`, `unpaid`, `canceled`, `incomplete`, `incomplete_expired`, `paused`, or no subscription — returns `402` `membership_inactive` and does not create a task, except a **question** about a paid one-time visit while `VISIT_FOLLOWUP_DAYS` (default 7) is still open. That question uses the same rate limit, requires the signed-in email, and checks Turnstile when it is configured. Refills stay a member benefit. The page tells anyone outside the window to pay $75 or resubscribe. No chart under this email returns `no_chart`. 5 requests per 10 minutes per IP.
- Check-in reminders, the visit-summary email, and HSA/FSA receipts are documented in [`docs/care-followup.md`](docs/care-followup.md).
- Request text goes only to Akute; the physician heads-up email (needs `NOTIFY_TO`) has no identifiers or clinical detail. The membership row stores email, Stripe ids, and status — not the request.
- Needs `STRIPE_SECRET_KEY` with read access to Customers and Subscriptions for the live fallback. `SUPABASE_SERVICE_ROLE_KEY` stores the webhook status. Without either, member benefits stay off.
- `GET /api/member?check=1` is a config probe.

## Stripe and Akute

Stripe is the membership record (who is paid up). Akute is the chart. They are linked by `api/stripe-webhook.js`:

- Stripe objects: product `iSpry Membership` (`prod_VRBCyeljETgFAS`). New members: price `price_1UjQt4PVEdwiKcT6o6TO3f8A` ($125/month), Payment Link `plink_1UjQt9PVEdwiKcT6KNv5brFZ` (Dec 5, 2026). Grandfathered members stay on price `price_1UQIqYPVEdwiKcT6jkiyd9jb` ($100/month); its Payment Link `plink_1UQIqwPVEdwiKcT6MhstbCr2` is still active but no longer linked from the site. Customer portal `bpc_1UQIs8PVEdwiKcT6Bt7S8cOc` (card update, receipts, cancel at period end), webhook endpoint `we_1UQIsYPVEdwiKcT63BEY9lgm` → `https://ispry.ai/api/stripe-webhook`.
- On `checkout.session.completed` the webhook copies the Akute patient id onto the Subscription and Customer metadata, then creates an Akute **task** on that patient: "iSpry membership ACTIVE — paid via Stripe". A one-time Checkout (`mode=payment`) with an unpaid manual capture is the "one-time visit AUTHORIZED" task, not a membership. A Checkout that is already paid is the "one-time visit PAID" task.
- On `customer.subscription.updated` (status change or cancel scheduled), `customer.subscription.deleted`, and `invoice.payment_failed` it creates the matching task (inactive / cancel-scheduled / payment-failed, p1 when care should be held) and writes the subscription status to `ispry_memberships`. `invoice.payment_failed` on a subscription sets `past_due`. `invoice.paid` on a subscription (add this event on the existing Stripe webhook endpoint) sets the status back to `active` and does not create a task. A one-time visit payment does not mark anyone as a member.
- On `charge.refunded` and `charge.dispute.created` it creates a refund or dispute task and emails the physician the same no-identifier heads-up. A dispute asks the office to hold non-urgent care. A refund does not by itself cancel a subscription or change `ispry_memberships`. `charge.refunded` also reconciles `ispry_requests` when the charge matches a recorded visit. The condition is never copied out of Stripe metadata or dispute evidence.
- A one-time Checkout (`mode=payment`) is stored in `ispry_requests` (payment intent, amount, email, capture status — no condition). An ineligible visit releases an uncaptured hold, or refunds a captured charge. Accepting the visit, or completing the Akute task, captures the hold. The Akute task includes the review id. See [`docs/visit-authorization.md`](docs/visit-authorization.md) and [`docs/ineligible-refunds.md`](docs/ineligible-refunds.md).
- `ispry_profiles` stores the account (name, age, sex, Tennessee) only. Subscription status for benefit checks lives in `public.ispry_memberships` (`supabase/migrations/20261126120000_ispry_memberships.sql`). The webhook does not write the profile row. A status is stored only when the Stripe event's `created` time is at least as new as the status already saved. A delayed event does not change the row and does not refresh the six-hour cache. Run that migration in the Supabase SQL editor. Until the row exists, benefit checks use Stripe live.
- Handled Stripe event ids are recorded in `public.ispry_stripe_events` (see `supabase/migrations/20261124120000_ispry_stripe_events.sql`) when `SUPABASE_SERVICE_ROLE_KEY` is set. A repeat delivery of the same event id is acknowledged and skipped. The row is written after a successful handle, so a failed Akute call is not marked done and Stripe can retry. The table has RLS, no client grants, and no event payload. Without the service role key the webhook still runs and does not dedupe.
- Tasks, never chart edits: nothing enters the chart until the physician acts. A member who paid without a handoff (generic Join button) is matched by exact email; if no single match, the task is created unlinked and tagged `needs-linking`.
- A non-2xx response makes Stripe retry, so a transient Akute outage still ends in a task.

`api/checkout.js` advertises the public membership checkout and portal URLs. The $75 visit URL is included only when `STRIPE_VISIT_USE_PAYMENT_LINK=1`. The default visit flow creates a Checkout Session from `api/handoff.js` and does not charge until the physician accepts.

## Akute handoff (`api/handoff.js`)

When Spry finishes a normal intake (`[READY]`), or when a pathway ends with **Become a member** (`[MEMBER]`), the patient sees a short form (name, DOB, sex, email, mobile, Tennessee confirmation, telehealth consent, optional SMS opt-in). Identifiers go only to Akute, never to the AI model.

The function then:
1. Finds or creates the patient in Akute.
2. Counts this month's appointments (flags the 3-visit cap; advisory, never blocks).
3. Creates a task for the physician with the Spry summary (tagged SAME DAY / OVER 3-VISIT CAP when relevant). If the browser sent a pathway id, the task records it as a patient-reported label only. It does not say that an education or contraindication screen was completed, because the server cannot verify that screen. When `AKUTE_MED_HISTORY=1`, the task also lists chart medications and any cached Surescripts history already in Akute, next to medications the synopsis already labeled. That section stays in Akute. A task, not a signed note, so nothing enters the chart under the physician's name until reviewed.
4. For a paid visit or a new membership (`after: "pay"`): returns the Stripe checkout URL (`checkout_url`, with `client_reference_id` + `prefilled_email`). For an included member visit (`after: "book"`): returns Akute follow-through links — forms (demographics + pharmacy) and self-scheduling — only after the server confirms `active` or `trialing`. Anyone else gets `402` `membership_inactive` and no chart write. Omitting `after` with no pathway is treated as `book` and is gated the same way.

Adults 18+ only; must be located in Tennessee.

The consent checkbox links to `/telehealth-consent.html`. The Akute task records the server time of acceptance and `CONSENT_VERSION` (in `api/handoff.js`). When the consent text changes, bump the version on the page and the constant together.

Patient follow-through in Akute (after handoff):
1. Complete demographics in the Akute form bundle.
2. Enter preferred pharmacy (required for e-prescribing).
3. Book the visit via self-scheduling.

Forms and booking default to the live iSpry Akute links (Address + Preferred Pharmacy bundle, then self-scheduling). Override with `AKUTE_FORMS_URL` / `AKUTE_BOOKING_URL` if a bundle is republished. Step-by-step: [`docs/akute-intake-setup.md`](docs/akute-intake-setup.md).

Environment variables (Vercel project settings, never committed):
- `AKUTE_API_KEY` (Akute Settings > Developer)
- `AKUTE_USER_ID` (the physician's Akute user id)
- optional `AKUTE_FORMS_URL` (defaults to `https://ispry.akutehealth.com/forms/6afb373681e9b56ea6ffacd2`)
- optional `AKUTE_BOOKING_URL` (defaults to `https://ispry.akutehealth.com/appointments`)
- optional `AKUTE_BASE_URL` (default `https://api.akutehealth.com/v1`), `VISIT_CAP` (default 3)
- optional `AKUTE_MED_HISTORY` — set to `1` only after Surescripts medication-history consent is enabled in Akute. Default off. Reads the chart medication list and cached external history onto the physician's task. Does not email drug names. See [`docs/medication-history.md`](docs/medication-history.md).
- optional `AKUTE_MED_HISTORY_TIMEOUT_MS` (default 4000) — per-read timeout for that medication lookup

Config probe: `GET /api/handoff?check=1` reports `akute_configured`, `forms_configured`, `booking_configured`, plus the public `forms_url` / `booking_url`.

Physician lab orders use the same Akute key and user id. The physician chooses a curated panel (CMP, lipid panel, A1c, TSH, or CBC) and the server posts it to Akute. Setup, including the lab account and result webhooks: [`docs/lab-orders.md`](docs/lab-orders.md).
- optional `SUPABASE_URL`, `SUPABASE_ANON_KEY` for the account gate
- `STRIPE_WEBHOOK_SECRET` (Stripe → Developers → Webhooks → the ispry.ai endpoint → Reveal signing secret) — required for `/api/stripe-webhook`
- `STRIPE_SECRET_KEY` (a restricted key with Subscriptions: write, Customers: write, Checkout Sessions: write, PaymentIntents: write, and Refunds: write) — lets the webhook store the Akute patient id on the subscription, authorize and later capture or void a $75 visit, and refund a visit that was already captured; without it, later events fall back to email matching and the refund or void is reported to the physician instead of issued
- optional `STRIPE_MEMBERSHIP_PRICE_ID` (default `price_1UjQt4PVEdwiKcT6o6TO3f8A`) — the price the physician Stripe setup check expects to be $125/month (`GET /api/ops?check=stripe`, see `docs/ops-metrics.md`)
- optional `STRIPE_CHECKOUT_URL`, `STRIPE_PORTAL_URL`, `STRIPE_VISIT_URL` (one-time $75 Payment Link: automatic fallback when authorization cannot start, and the only visit checkout when `STRIPE_VISIT_USE_PAYMENT_LINK=1`), optional `STRIPE_VISIT_PRICE_ID`
- optional `RESEND_API_KEY` + `NOTIFY_TO` (+ `NOTIFY_FROM` once the ispry.ai domain is verified in Resend) — emails the physician a no-identifier heads-up when an intake task or membership event lands in Akute
- `CRON_SECRET`, `AKUTE_WEBHOOK_SECRET`, and the review-queue migration — stale-review alerts and PHI-free patient status mail. Setup: [`docs/care-status.md`](docs/care-status.md)

Until `AKUTE_API_KEY` and `AKUTE_USER_ID` are set, the form stays up and tells the patient Akute is not connected yet (no redirect).

When Akute is configured, a successful `[READY]` handoff auto-opens the forms link first when set (demographics + pharmacy), otherwise the booking link (`location.replace`, with on-page CTAs if redirect is blocked). If both URLs are missing, the patient stays on a confirmation card and the office helps finish follow-through. Visit-cap is advisory and does not block booking. Pathway membership handoffs go to Stripe checkout instead.

## API guards

`api/spry.js`, `api/speak.js`, `api/handoff.js`, `api/checkout.js`, `api/member.js`, `api/review.js`, `api/lab-orders.js`, `api/ops.js`, `api/bot-check.js`, and `api/auth-config.js` share `api/_lib/guard.js`. `api/stripe-webhook.js` does not: Stripe signs that request, and it often arrives with no `Origin`. `GET /api/health` does not either: uptime monitors do not send an `Origin`.
- Browser POSTs must send an allowlisted `Origin` (`https://ispry.ai`, `https://www.ispry.ai`, `https://ispry-ai.vercel.app`, localhost, or an `ispry` `*.vercel.app` preview). A POST with no `Origin` is rejected. GET config probes still allow a missing `Origin` so the uptime check can run.
- `/api/spry`, `/api/speak`, and `/api/handoff` require a Supabase access token (`Authorization: Bearer …`). The server checks it with Supabase Auth and accepts only a confirmed email. The emergency reply on Spry is the exception: a message that matches the 911/988 screen returns the canned warning with no account and no model call. The same screen also runs in the browser before any request.
- Handoff files the chart under the signed-in email. A different email on the form is refused.
- When `SUPABASE_SERVICE_ROLE_KEY` is set, Spry reads age, sex, and Tennessee from `ispry_profiles` and ignores a client-typed Visit basics line. If that read fails, Spry does not call the model. The same key enables durable per-user daily caps (Central time) in `ispry_usage_daily`: 40 Spry calls, 80 spoken replies, and 6 handoffs. Run `supabase/migrations/20261123120000_ispry_usage_daily.sql`. The table has RLS and no client policies. The same key records handled Stripe event ids in `ispry_stripe_events` (`supabase/migrations/20261124120000_ispry_stripe_events.sql`). Without the service role key, the session is still required and the in-memory per-IP limit still applies; the daily cap is not durable, and the Stripe webhook does not dedupe.
- Spry keeps at most 32 messages (1,500 characters for a patient message, 3,500 for a Spry reply) and 900 output tokens. Patient answers that fall outside that window are sent as one earlier-answers line, each still tied to the question that prompted it.
- Optional Cloudflare Turnstile (`TURNSTILE_SITE_KEY` and `TURNSTILE_SECRET_KEY`, both required). Account creation calls `/api/bot-check`. Spry verifies one Turnstile token per browser session, then sets an httpOnly HMAC cookie (`ispry_human`, path `/api/spry`, about 2 hours idle, 4 hours absolute) that later `/api/spry` turns accept. The per-IP rate limit and the daily cap still apply. If either Turnstile env var is unset, the check is skipped. Optional `SPRY_HUMAN_SECRET` signs that cookie; when it is unset the server uses `TURNSTILE_SECRET_KEY`.
- Per-IP rate limits — durable when `UPSTASH_REDIS_REST_URL` + `UPSTASH_REDIS_REST_TOKEN` are set; otherwise warm-isolate memory fallback. Prefer also enabling Vercel Firewall rate limits on `/api/*`
- Server-side Visit basics gate on Spry (age 18+, Tennessee) when the profile row is not available

Vercel Firewall also rate-limits `/api/*` (except the Stripe webhook) at 60 requests per minute per IP — configured in the Vercel dashboard, not in this repo.

### Optional env vars for these guards

Set them in the Vercel project. Do not commit the values.

| Variable | Purpose |
| --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Server-only. Durable daily caps, the account-row visit basics, and ineligibility refund rows. Never expose this to the browser. |
| `PHYSICIAN_EMAILS` | Comma-separated sign-in emails allowed to mark a visit ineligible or accepted, to order a curated lab panel, and to open `/api/ops`. A Supabase `app_metadata.role` of `physician` or `admin` is allowed too. |
| `TURNSTILE_SITE_KEY` | Cloudflare Turnstile site key (public). Returned by `/api/auth-config` only when the secret is set too. |
| `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile secret. Stays on the server. Also signs the Spry human-session cookie when `SPRY_HUMAN_SECRET` is unset. |
| `SPRY_HUMAN_SECRET` | Optional. Dedicated HMAC key for the Spry human-session cookie (at least 16 characters). Leave unset to sign with `TURNSTILE_SECRET_KEY`. |

Before launch: run the usage migration in the Supabase SQL editor, add the service role key in Vercel, and create a Turnstile widget (hostnames `ispry.ai` and the Vercel preview domain) if you want the bot check on. Until those are set, sign-in is still required and Turnstile stays off.

## Uptime check

`.github/workflows/uptime.yml` probes the live site every 10 minutes from GitHub Actions: the homepage plus `GET /api/health` and the config endpoints `GET /api/spry?check=1`, `GET /api/handoff?check=1`, `GET /api/checkout`, `GET /api/stripe-webhook`, and `GET /api/auth-config`. Probes spend no model tokens and never touch Akute or Stripe. A failed run emails the repo owner (GitHub notifications for failed workflows, on by default). Run it on demand from the Actions tab via "Run workflow".

`GET /api/health` returns `200` and JSON `{ "status": "ok", ... }` with booleans for whether Supabase, the Supabase service role, the Stripe webhook secret, the Stripe secret key, Resend (`RESEND_API_KEY` and `NOTIFY_TO`), Turnstile, Akute, `CRON_SECRET`, and an Akute webhook secret are configured. It does not return secret values, emails, or any patient information. It does not check `Origin`. Turnstile and the service role may be `false` until those optional env vars are set; a monitor should require HTTP 200 and `"status":"ok"`, not every boolean.

An unexpected 5xx from `/api/spry`, `/api/speak`, `/api/handoff`, `/api/checkout`, or `/api/stripe-webhook` sends one internal email through the same Resend path as other physician heads-up mail (`RESEND_API_KEY` + `NOTIFY_TO`). The same mail fires when the Stripe webhook or the Akute handoff throws. At most one email per error type per 15 minutes per warm instance. The body is the route name, error class, a short operational message, and the request id — not the patient's message or condition.

### External uptime monitor

GitHub Actions only runs while the repository is active. A free external check is a useful second pair of eyes and does not need a paid status-page vendor.

1. Create a free account at [UptimeRobot](https://uptimerobot.com) (or any monitor that can request a URL).
2. Add an HTTP(s) monitor named `iSpry health`.
3. URL: `https://ispry.ai/api/health`. Method GET. The monitor must not send a patient cookie or an `Authorization` header.
4. Interval: 5 minutes. Expect HTTP 200. If the product supports a keyword, require `"status":"ok"`.
5. Alert contact: the same inbox as `NOTIFY_TO` (the physician). Leave the monitor's public status page off if you do not want a public uptime badge.
6. Optional second monitor: `https://ispry.ai/` expecting HTTP 200 and the word `Spry`, so a broken homepage is separate from an API failure.

Do not point the monitor at `/api/spry` or `/api/handoff` without `check=1`. Those POST routes spend model credits or write to the chart. `/api/health` does neither.

## Accessibility

The chat is a `role="log"` with `aria-live="off"`; a visually hidden announcer (`#srLive`) reads each finished reply, error, and next-step card once, so streamed replies are not read chunk by chunk. Every bubble carries a hidden "You said" / "Spry said" label. The handoff form and the emergency card take keyboard focus when they appear (the composer is hidden at that point). Chat cards use `<h2>` so heading order stays valid under the hero `<h1>`. A "Skip to Spry" link is the first Tab stop.

