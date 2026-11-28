# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

Static HTML/CSS/JS in `public/` on Vercel. Serverless API routes in `api/` (Spry AI intake, TTS, Auth config, Stripe checkout links, Stripe webhook → Akute tasks, handoff). Supabase Auth + `ispry_profiles`. Stripe for cash-pay membership/visit. Akute for chart/tasks. Resend for auth SMTP (onboarding@sprymd.ai).

## Users

Adults physically in Tennessee who need physician-led telehealth without an urgent-care drive. Secondary: West Tennessee employers asking about a small-employer plan. Physicians may browse `/physicians.html` for recruitment interest.

## Product Purpose

iSpry lets a Tennessean describe a problem to Spry (AI intake), then a Tennessee-licensed physician (DO) reviews the case 24/7, including nights, weekends, and holidays. Cash-pay: $49 one-time visit or $100/month membership (up to 3 visits / month, up to 3 problems / visit).

## Positioning

Physician-led rural/West Tennessee telehealth with AI that prepares the case and never diagnoses or prescribes. “Just ask.” is the product promise: talk or type, no waiting room.

## Constraints

- Adults 18+; physically in Tennessee during the visit
- Not for emergencies (911 / 988)
- No controlled substances; no Medicare enrollment/billing
- Weight loss is offered; a GLP-1 is a physician decision, never promised by Spry, medication billed separately
- Chat education is not the chart; identifiers go to Akute after handoff/pay
- Condition/problem never sent to Stripe
- HIPAA via Akute chart; site uses Vercel Web Analytics only (no Meta Pixel / GA)

## Evidence

- Live: https://ispry.ai
- A Tennessee-licensed physician (DO) · (731) 415-0724
- Stripe membership Payment Link via `/api/checkout`. The $49 visit authorizes the card and captures it when the physician accepts (`docs/visit-authorization.md`). Physician counts are at `/ops.html` (`docs/ops-metrics.md`).
- Akute handoff configured (`/api/handoff?check=1`)
- Supabase Auth + Resend SMTP confirmed for account email

## Open decisions

- Google Business Profile not created yet (manual) — see [`docs/google-business-profile.md`](docs/google-business-profile.md)

## Notes (inferred)

Facts above are inferred from README, live site copy, and API checks. Visual direction stays in DESIGN.md / existing CSS (dark ink + acid lime on a solid canvas)—not decided here.
