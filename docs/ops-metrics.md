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
