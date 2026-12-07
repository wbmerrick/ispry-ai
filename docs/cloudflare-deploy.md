# Put iSpry on Cloudflare Workers

The site can run on Cloudflare Workers and on Vercel from the same branch. `vercel.json` stays. Cloudflare reads that file for redirects, security headers, and which cron path to call. You do not have to choose one host in the repo.

Use **Workers with static assets**, not Pages. Pages is the older product. Workers serves `public/` and runs `api/` in one project, and cron triggers are built in.

Spry chat and Spry speech stay on the **Vercel AI Gateway**. They are not sent to a Cloudflare model. Names, email, phone, date of birth, and the chart still go only to Akute, which is what the existing handlers already do. This adapter does not add another destination for them.

## Before you start

Cloudflare Workers Free is the plan that fits a move off Vercel Hobby. Cloudflare does not label that plan as personal-use only. Read the current [Self-Serve Subscription Agreement](https://www.cloudflare.com/terms/) before you rely on that for the practice.

The limits that matter are on the [Workers limits](https://developers.cloudflare.com/workers/platform/limits/) page:

- **100,000 Worker requests a day.** This project runs the Worker on every request so it can add the same security headers as Vercel. The Content-Security-Policy is about 3,900 characters. A Cloudflare `_headers` file allows only 2,000 characters on a line, so the Worker has to attach it. A page view counts toward the daily cap.
- **10 milliseconds of CPU time** per request. Waiting on Stripe, Akute, Supabase, Resend, or the AI Gateway does not count. Work the Worker does itself, such as reading a long Spry reply, does.
- **50 subrequests** per request (calls the Worker makes out to other APIs).
- **5 cron triggers per account.** This site uses 2.

If you pass the daily cap, or Spry hits the CPU limit, Workers Paid is $5 a month and raises both. See [Workers pricing](https://developers.cloudflare.com/workers/platform/pricing/).

## 1. Create the project

From the repo root, after `npm install`:

```sh
npx wrangler login
npx wrangler deploy
```

`npx wrangler dev` serves the site on your machine first. Check the homepage, `http://127.0.0.1:8787/api/health`, and `http://127.0.0.1:8787/pricing` before you deploy.

Or connect GitHub in the dashboard:

1. [Workers](https://dash.cloudflare.com/) → Create → Import a repository.
2. Choose this GitHub repo.
3. Production branch: **`cursor/ispry-ai-site`**. That is the branch the live site uses. Do not point production at `main` unless you have moved production there.
4. Build command: leave empty. Deploy command: `npx wrangler deploy`. Root directory: the repo root.
5. Turn off preview deploys for other branches until you want them. A `workers.dev` URL is public. The API origin check does not allow a `workers.dev` host for browser POSTs, so Ask Spry from that hostname is rejected. Use localhost or `ispry.ai` to test chat.

The config file is `wrangler.jsonc`. Do not put secret values in it.

## 2. Add environment secrets

Add these in the Worker → Settings → Variables and Secrets, as encrypted secrets. Or run `npx wrangler secret put NAME` and paste the value when it prompts. Do not commit values, and do not paste them into chat.

For local `wrangler dev`, put `NAME=value` lines in `.dev.vars` in the repo root. That file is gitignored.

### Required for Spry (AI Gateway)

On Vercel, the deployment can sign in to the gateway with `VERCEL_OIDC_TOKEN`. Cloudflare does not create that token. Create an API key in the Vercel dashboard under AI Gateway and store it as:

| Name | Why |
| --- | --- |
| `AI_GATEWAY_API_KEY` | Spry chat (`https://ai-gateway.vercel.sh/v1/chat/completions`) and Spry speech. Required on Cloudflare. |

Do not add these. The code ignores them. They used to point Spry at a Cloudflare model, and that path stays off:

- `CLOUDFLARE_API_TOKEN`
- `CF_API_TOKEN`
- `CF_ACCOUNT_ID`
- `SPRY_CLOUDFLARE_FALLBACK`
- `VERCEL_OIDC_TOKEN`

### The rest, copied from the Vercel project

Set the same names you already use on Vercel. Skip any you have not set there.

**Account and chart**

- `SUPABASE_URL`
- `SUPABASE_ANON_KEY`
- `SUPABASE_SERVICE_ROLE_KEY`
- `AKUTE_API_KEY`
- `AKUTE_USER_ID`
- `AKUTE_WEBHOOK_SECRET`

**Payments**

- `STRIPE_SECRET_KEY`
- `STRIPE_WEBHOOK_SECRET`

**Email**

- `RESEND_API_KEY`
- `NOTIFY_TO`
- `NOTIFY_FROM`

**Bot check and cron**

- `TURNSTILE_SITE_KEY`
- `TURNSTILE_SECRET_KEY`
- `CRON_SECRET`

**Optional**

- `SPRY_HUMAN_SECRET`
- `PHYSICIAN_EMAILS`
- `STRIPE_CHECKOUT_URL`
- `STRIPE_PORTAL_URL`
- `STRIPE_VISIT_URL`
- `STRIPE_VISIT_PRICE_ID`
- `STRIPE_MEMBERSHIP_PRICE_ID`
- `STRIPE_VISIT_USE_PAYMENT_LINK`
- `UPSTASH_REDIS_REST_URL`
- `UPSTASH_REDIS_REST_TOKEN`
- `AKUTE_BASE_URL`
- `AKUTE_FORMS_URL`
- `AKUTE_BOOKING_URL`
- `AKUTE_MED_HISTORY`
- `AKUTE_MED_HISTORY_TIMEOUT_MS`
- `AKUTE_MEDICATION_WEBHOOK_SECRET`
- `AKUTE_LAB_WEBHOOK_SECRET`
- `AKUTE_LAB_PERFORMER_ID`
- `AKUTE_LAB_CONFIG`
- `AKUTE_LAB_BILLING`
- `AKUTE_LAB_DIAGNOSES`
- `AKUTE_LAB_PARTNER`
- `AKUTE_LAB_PANELS`
- `AKUTE_LAB_ACCOUNT`
- `PRACTICE_TAX_ID`
- `PRACTICE_NPI`
- `VISIT_CAP`
- `VISIT_FOLLOWUP_DAYS`
- `STALE_QUEUE_MINUTES`
- `STALE_ALERT_WINDOW_MINUTES`
- `REFILL_INTERVAL_DAYS`
- `XAI_API_KEY` or `GROK_API_KEY` (optional direct speech; still not Cloudflare)
- `SPRY_VOICE_ID`
- `SPRY_OPENAI_VOICE`
- `SPRY_GOOGLE_VOICE`
- `SPRY_VOICE_SPEED`
- `SPRY_VOICE_STYLE`
- `NEXT_PUBLIC_SUPABASE_URL`
- `NEXT_PUBLIC_SUPABASE_ANON_KEY`

`GET /api/health` returns booleans for whether the important ones are set. It does not return the values. A monitor should require HTTP 200 and `"status":"ok"`.

## 3. Cron

The schedules are already in `wrangler.jsonc`. Deploying the Worker installs them. You do not add a separate cron product.

| UTC schedule | Path | What it does |
| --- | --- | --- |
| `*/15 * * * *` | `/api/stale-queue` | Stale-review email |
| `0 14 * * *` | `/api/refill-reminder` | Daily refill check-in mail (14:00 UTC) |

Cloudflare's scheduler does not send the `Authorization` header Vercel sends. The Worker adds `Authorization: Bearer <CRON_SECRET>` and then calls the same route. Set `CRON_SECRET` or both jobs stay closed (they return 503, and the trigger is marked failed).

These two schedules use 2 of the 5 cron triggers on the free plan. The 15-minute job is allowed on Workers Free. It was the one Vercel Hobby could not run.

## 4. Move ispry.ai with little downtime

The Vercel project has been answering HTTP 402, so the public site is already not serving. Do the Cloudflare deploy and the secret list first. Point DNS only when `workers.dev` shows the homepage and `/api/health`.

1. Deploy, then open the `workers.dev` URL from the deploy output. Confirm the homepage loads, `/api/health` is HTTP 200 with `"status":"ok"`, and `/pricing` redirects to `/pricing.html`.
2. Add the secrets in the step above before you attach the domain.
3. In the Cloudflare dashboard, **Add a site** for `ispry.ai`. Cloudflare copies the current DNS records. Leave those records as they are until the Worker is ready.
4. At the domain registrar, change the nameservers to the two Cloudflare shows you. Records Cloudflare imported (including mail) keep working through the change.
5. If the site is up on Vercel again and you want the shortest gap: a day ahead, lower the TTL on the `ispry.ai` address records to 5 minutes. Then change nameservers.
6. Worker → Settings → Domains & Routes → Add **`ispry.ai`** and **`www.ispry.ai`**. Cloudflare creates proxied DNS records for those names. If it says an old Vercel A or CNAME conflicts, delete that old record.
7. Leave the Stripe webhook URL as `https://ispry.ai/api/stripe-webhook`. Leave the Supabase Site URL as `https://ispry.ai`. In the Turnstile widget, keep `ispry.ai`. Add a `workers.dev` hostname only if you test the bot check there.
8. Watch `https://ispry.ai/` and `https://ispry.ai/api/health`. Keep the Vercel project for a day so you can point the nameservers back. `vercel.json` stays in the repo either way.

`www.ispry.ai` and `ispry.ai` are both allowed by the API origin check. The repo does not redirect one to the other. Attach both. A www-to-apex redirect, if you want one, is a Cloudflare Redirect Rule in the dashboard.

## What is different from Vercel

- **AI Gateway needs `AI_GATEWAY_API_KEY`.** `VERCEL_OIDC_TOKEN` exists only on Vercel.
- **Strict-Transport-Security** is sent on the public HTTPS site, same value as `vercel.json`. It is left off for `localhost` and `127.0.0.1` so `wrangler dev` does not force your browser onto HTTPS for every local site.
- **Client IP** for rate limits is Cloudflare's `CF-Connecting-IP`. A caller-supplied `X-Real-IP` is not trusted on Cloudflare.
- **Short paths** such as `/pricing` are a **308** redirect to the `.html` file, matching `vercel.json` (`permanent: true`). Cloudflare's default would instead serve `pricing.html` at `/pricing` with status 200. `/pricing.html` itself is unchanged.
- **`/pricing/`** (trailing slash) redirects the same way as `/pricing`.
- **Unknown URLs** return **404** with `public/404.html` and `X-Robots-Tag: noindex`. The page already has a noindex meta tag. The header is also set on any 404, not only when the path is exactly `/404.html`.
- **Cron** is fired by Cloudflare and then the Worker calls the Vercel cron paths with the bearer secret. The routes themselves are unchanged.
- **Vercel Firewall** (60 requests a minute on `/api/*`, set in the Vercel dashboard) is not copied. The per-route limits in `api/_lib/guard.js` still run. Upstash still works if those two secrets are set.
- **Browser POSTs** must still come from `https://ispry.ai`, `https://www.ispry.ai`, localhost, or an `ispry` `*.vercel.app` host. A `workers.dev` preview host is not on that list.
- **Request bodies** to the Node-style routes are limited to 1 MB. Stripe and Akute webhooks use the raw request and their own limits.
- If a handler throws, the response is `{"error":"failed"}`. The exception text is not copied into the response.
- **Workers Free CPU and daily request caps** are tighter than a Vercel function's `maxDuration`. Wall-clock time can still cover a slow AI Gateway call, because waiting does not spend the 10 ms CPU budget. If a real Spry reply is cut off with a CPU error, that is the free-plan limit, and Workers Paid raises it.
- `AKUTE_BASE_URL`, `VISIT_CAP`, and the `SPRY_VOICE_*` defaults are read when the Worker first loads the route modules. Changing them takes a new deploy or a fresh isolate, the same as a Vercel cold start.

## Local check

```sh
npm install
npm test
npx wrangler dev
```

`npm test` includes the adapter tests. It does not call Cloudflare, Stripe, Akute, or the AI Gateway.
