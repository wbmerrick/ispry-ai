# Practice metrics

`GET /api/ops` and `https://ispry.ai/ops.html` show counts for the physician. The response is numbers, minute totals, and `YYYY-MM-DD` dates. It does not return names, emails, request text, or clinical text.

The page is `noindex` and disallowed in `robots.txt`. The same session rules as `/api/review` apply: a confirmed Supabase user whose email is in `PHYSICIAN_EMAILS`, or whose `app_metadata.role` is `physician` or `admin`. Anyone else gets `403`. A missing session gets `401`.

`?days=` is `7`, `30`, or `90`. The default is 30. Days are America/Chicago, matching the usage caps.

| Field | Source |
| --- | --- |
| `requests_per_day` | `ispry_review_queue` rows that are queued, reviewed, or closed, grouped by the Chicago day of `submitted_at`. Rows still waiting on payment are not counted. |
| `time_to_review.median_minutes` and `p90_minutes` | Minutes from `submitted_at` to `reviewed_at` on those rows. Nearest-rank. |
| `ineligible_rate` | `ispry_requests` opened in the window whose decision is `ineligible` or `accepted`. Undecided rows are not in the denominator. |
| `refunds` | `refund_status=succeeded` |
| `voids` | `capture_status=canceled` |
| `expired_authorizations` | `capture_status=expired` |
| `funnel.spry_calls` | Sum of `ispry_usage_daily` endpoint `spry`. One visit can be several calls. |
| `funnel.handoffs` | Sum of endpoint `handoff` (chart filings). |
| `funnel.queued_for_review` | Queue rows in the window that reached the physician. |
| `stale_alerts_sent` | `ispry_ops_events` kind `stale_alert` (one row per email, not per request). |
| `auth_expiry_alerts_sent` | Kind `auth_expiry_alert`. |

Each query reads at most 1,000 rows. `truncated` is true when any of those queries hit that cap, including usage and alert events.

`ispry_ops_events` is created by `supabase/migrations/20261128210000_ispry_visit_authorization.sql`. Service role only. A missing usage or events table leaves those counts null and still returns the request counts when `ispry_requests` and `ispry_review_queue` are readable.

## Stripe setup check

`GET /api/ops?check=stripe` (same physician session rule), or **Check Stripe setup** on `/ops.html`, answers two setup questions without moving money:

1. **Does the Stripe key have the permissions the site needs?** It probes Customers read/write, Subscriptions read/write, Checkout Sessions write, PaymentIntents write, and Refunds write. Write probes call update/cancel/expire on ids that cannot exist (`…ispry_readiness_probe`) with an empty body. A permitted key gets `404` (reported `ok`); a missing permission gets `403` (reported `missing`). Nothing is created, charged, captured, or refunded.
2. **Are the prices right?** The membership price (`STRIPE_MEMBERSHIP_PRICE_ID`, default `price_1UjQt4PVEdwiKcT6o6TO3f8A`) must be active, $125, monthly. If `STRIPE_VISIT_PRICE_ID` is set, it must be active, $75, one-time; otherwise the visit uses the $75 amount set in code (`inline`). Reading a price needs Prices: Read on the key; without it the result is `no_permission`.

`ready` is true only when every permission is `ok`, both prices pass, the webhook signing secret is set, and the key is a live key. The response has the key mode (`live`/`test`) and kind (`restricted`/`secret`), never the key itself, and no patient data.
