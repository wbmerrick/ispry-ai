# Put the iSpry site on AWS

This is the owner checklist. It hosts the site that is already in this repo: the pages in `public/` and the `api/` routes. It does not create a new database, and it does not change the Spry model.

Vercel and Cloudflare keep working. `vercel.json` is still their config, and it is also where this stack reads redirects, security headers, and the two cron schedules.

Nothing in this file is legal advice. Have a healthcare attorney look at the setup before real patients use it. Accepting Amazon's agreement does not, by itself, make the practice compliant.

## Why this shape

AWS CDK (the `aws/cdk/` app) fits because the site is a CloudFront distribution in front of a private S3 bucket and a Lambda function URL, plus schedules, a GitHub sign-in role, and headers generated from `vercel.json`. One deploy command wires those together.

The services in the stack are on Amazon's HIPAA eligible-services list: S3, CloudFront (including CloudFront Functions), Lambda, EventBridge Scheduler, Systems Manager Parameter Store, KMS (the key Parameter Store uses), CloudWatch Logs, IAM, and ACM once you attach a certificate. Open the current list in AWS Artifact when you accept the agreement, because Amazon updates it.

Spry still calls the Vercel AI Gateway. Amazon Bedrock is a HIPAA-eligible place to run a model under the AWS agreement. This stack does not switch models.

## 1. Create the account

Use a new AWS account for iSpry, not a personal account that already holds unrelated projects.

Region for this stack: **US East (Ohio) / us-east-2**. CloudFront is global. The only piece that must live in **US East (N. Virginia) / us-east-1** is the TLS certificate, and only when you attach `ispry.ai`.

## 2. Turn on MFA

1. Sign in as the root user once.
2. Account menu → Security credentials → Multi-factor authentication → Assign an authenticator app.
3. In IAM, create an admin user for everyday work and turn on MFA for that user too.
4. Sign out of root. Do not use the root user to deploy.

In Billing, add a budget alert (for example $50 a month) so a surprise shows up in email.

## 3. Accept the AWS agreement

AWS Artifact → Agreements → **AWS Business Associate Addendum** → review it → accept it for this account.

That agreement covers eligible AWS services in this account. It does not cover Supabase, Stripe, Resend, Cloudflare Turnstile, or the Vercel AI Gateway. Those gaps are listed at the end.

## 4. One-time bootstrap and deploy

On your machine, from the repo root, with the admin user configured (`aws sts get-caller-identity` shows this account):

```sh
npm ci
npx cdk bootstrap aws://ACCOUNT_ID/us-east-2
npx cdk deploy IsprySite --context githubRepo=YOUR_GITHUB_OWNER/ispry-ai
```

Replace `ACCOUNT_ID` and `YOUR_GITHUB_OWNER`. Do not paste secret values into the command.

If this account already has a GitHub OIDC provider, add this to that first deploy:

```sh
--context githubOidcProviderArn=arn:aws:iam::ACCOUNT_ID:oidc-provider/token.actions.githubusercontent.com
```

Then set the Actions variable `AWS_GITHUB_OIDC_PROVIDER_ARN` to that same ARN. Later workflow runs pass it through. Without it, GitHub would try to create a second provider for `token.actions.githubusercontent.com`, and AWS allows only one. Leave the variable empty when the stack itself created the provider.

The command prints a CloudFront domain (`xxxx.cloudfront.net`), a bucket name, and `GitHubDeployRoleArn`. The site is not on `ispry.ai` yet.

Create the parameters in the next section before you judge the API. Pages work without them. `/api/health` returns `"status":"ok"` either way, with `false` for anything not set. It does not return secret values.

## 5. Secret names

Create each parameter in **Systems Manager → Parameter Store**, region **us-east-2**.

- Tier: Standard
- Type: SecureString
- Name: the path below, exactly
- Value: paste from the Vercel project, then close the page

Do not put values in git, in a screenshot, or in chat. The Lambda reads `/ispry/*` on a cold start. A value already set on the function is left alone. Adding a parameter does not require a new deploy; the next cold start picks it up.

`TURNSTILE_SITE_KEY` is the public site key (the page needs it). It is stored the same way so it is not committed.

Do not copy these. The code ignores them. They used to point Spry at a Cloudflare model:

- `CLOUDFLARE_API_TOKEN`
- `CF_API_TOKEN`
- `CF_ACCOUNT_ID`
- `SPRY_CLOUDFLARE_FALLBACK`
- `VERCEL_OIDC_TOKEN`

### Needed for the site to work as it does now

- `/ispry/AI_GATEWAY_API_KEY`
- `/ispry/SUPABASE_URL`
- `/ispry/SUPABASE_ANON_KEY`
- `/ispry/SUPABASE_SERVICE_ROLE_KEY`
- `/ispry/AKUTE_API_KEY`
- `/ispry/AKUTE_USER_ID`
- `/ispry/AKUTE_WEBHOOK_SECRET`
- `/ispry/STRIPE_SECRET_KEY`
- `/ispry/STRIPE_WEBHOOK_SECRET`
- `/ispry/RESEND_API_KEY`
- `/ispry/NOTIFY_TO`
- `/ispry/NOTIFY_FROM`
- `/ispry/TURNSTILE_SITE_KEY`
- `/ispry/TURNSTILE_SECRET_KEY`
- `/ispry/CRON_SECRET`

`AI_GATEWAY_API_KEY` is required here. Vercel can sign Spry in with `VERCEL_OIDC_TOKEN`. AWS cannot. Create a key in the Vercel AI Gateway dashboard and store it under that name. Spry chat and Spry speech keep using `https://ai-gateway.vercel.sh`. Amazon Bedrock is the HIPAA-eligible alternative under the AWS agreement. Do not change the model as part of this hosting move.

### Optional — set only what Vercel already has

- `/ispry/SPRY_HUMAN_SECRET`
- `/ispry/PHYSICIAN_EMAILS`
- `/ispry/STRIPE_CHECKOUT_URL`
- `/ispry/STRIPE_PORTAL_URL`
- `/ispry/STRIPE_VISIT_URL`
- `/ispry/STRIPE_VISIT_PRICE_ID`
- `/ispry/STRIPE_MEMBERSHIP_PRICE_ID`
- `/ispry/STRIPE_VISIT_USE_PAYMENT_LINK`
- `/ispry/UPSTASH_REDIS_REST_URL`
- `/ispry/UPSTASH_REDIS_REST_TOKEN`
- `/ispry/AKUTE_BASE_URL`
- `/ispry/AKUTE_FORMS_URL`
- `/ispry/AKUTE_BOOKING_URL`
- `/ispry/AKUTE_MED_HISTORY`
- `/ispry/AKUTE_MED_HISTORY_TIMEOUT_MS`
- `/ispry/AKUTE_MEDICATION_WEBHOOK_SECRET`
- `/ispry/AKUTE_LAB_WEBHOOK_SECRET`
- `/ispry/AKUTE_LAB_PERFORMER_ID`
- `/ispry/AKUTE_LAB_CONFIG`
- `/ispry/AKUTE_LAB_BILLING`
- `/ispry/AKUTE_LAB_DIAGNOSES`
- `/ispry/AKUTE_LAB_PARTNER`
- `/ispry/AKUTE_LAB_PANELS`
- `/ispry/AKUTE_LAB_ACCOUNT`
- `/ispry/PRACTICE_TAX_ID`
- `/ispry/PRACTICE_NPI`
- `/ispry/VISIT_CAP`
- `/ispry/VISIT_FOLLOWUP_DAYS`
- `/ispry/STALE_QUEUE_MINUTES`
- `/ispry/STALE_ALERT_WINDOW_MINUTES`
- `/ispry/REFILL_INTERVAL_DAYS`
- `/ispry/XAI_API_KEY`
- `/ispry/GROK_API_KEY`
- `/ispry/SPRY_VOICE_ID`
- `/ispry/SPRY_OPENAI_VOICE`
- `/ispry/SPRY_GOOGLE_VOICE`
- `/ispry/SPRY_VOICE_SPEED`
- `/ispry/SPRY_VOICE_STYLE`
- `/ispry/NEXT_PUBLIC_SUPABASE_URL`
- `/ispry/NEXT_PUBLIC_SUPABASE_ANON_KEY`

## 6. GitHub role, no long-lived keys

The first deploy creates `ispry-github-deploy`. It trusts only this repository on the branch `cursor/ispry-ai-site`. It can assume the CDK deploy roles from the bootstrap step. It has no access key.

1. Copy `GitHubDeployRoleArn` from the deploy output.
2. GitHub → this repository → Settings → Secrets and variables → Actions → Variables → New variable.
3. Name: `AWS_DEPLOY_ROLE_ARN`. Value: that ARN.
4. After you attach the domain in the next section, add two more variables: `AWS_DOMAIN` = `ispry.ai` and `AWS_CERTIFICATE_ARN` = the certificate ARN. Later workflow runs pass those in. Without them, a deploy would drop the domain off CloudFront.
5. If the first deploy used an existing GitHub OIDC provider, also set `AWS_GITHUB_OIDC_PROVIDER_ARN` to that ARN. Leave it empty when this stack created the provider.

`.github/workflows/aws-deploy.yml` is manual (Actions → Deploy AWS → Run workflow). Until the role variable is set, the run prints a note and does not deploy. After it is set, the workflow assumes the role with GitHub's OIDC token and runs `cdk deploy`. No AWS keys are stored in GitHub.

## 7. Move ispry.ai with little downtime

Do this only after the `cloudfront.net` address looks right: the home page, `/api/health`, `/api/checkout` (visit price 75), and `/pricing` (redirects to `/pricing.html`).

1. A day ahead, lower the TTL on the `ispry.ai` and `www.ispry.ai` records to 300 seconds (5 minutes). Leave every other record (email, domain checks) alone.
2. In AWS Certificate Manager, switch the console region to **US East (N. Virginia)**. Request a public certificate for `ispry.ai` and `www.ispry.ai`. Choose DNS validation.
3. Add the validation CNAME records at the DNS host you already use. Wait until the certificate says Issued. Copy the certificate ARN (it starts with `arn:aws:acm:us-east-1:`).
4. Deploy again:

```sh
npx cdk deploy IsprySite \
  --context githubRepo=YOUR_GITHUB_OWNER/ispry-ai \
  --context domain=ispry.ai \
  --context certificateArn=arn:aws:acm:us-east-1:ACCOUNT_ID:certificate/CERTIFICATE_ID
```

5. Point `ispry.ai` and `www` at the CloudFront domain from `DistributionDomain`. Use CNAME, or ALIAS / ANAME if the host requires that for the apex.
6. If DNS is on Cloudflare, set those records to **DNS only** (grey cloud). An orange-cloud proxy still sends visitors through Cloudflare, and the free Cloudflare plan is outside the AWS agreement.
7. Watch the site. Keep Vercel and the Cloudflare project up so you can point the records back.
8. After it looks right, raise the TTL again.

Stripe and Akute webhooks can stay on `https://ispry.ai/api/...`. The hostname does not change. Supabase redirect URLs stay on `https://ispry.ai` as well.

To roll back, point the DNS records at the previous targets. You do not have to delete the AWS stack to do that.

## 8. Monthly cost at low traffic

A small practice: page views, the intro video watched sometimes, a modest number of API calls, and the two scheduled jobs.

| Piece | About |
| --- | --- |
| S3 (the pages) | under $1 |
| CloudFront | $1–$10. Data out in the US is about $0.085 per GB. The intro video is what moves this. A few GB is about a dollar. |
| Lambda | under $1. The first-year free tier covers a small practice; after that this volume is still about a dollar. |
| EventBridge Scheduler | under $1. The jobs run a few thousand times a month. The price is about $1 per million runs. |
| Parameter Store (standard) | $0 |
| Secrets Manager (one secret CloudFront adds to API requests) | about $0.40 |
| CloudWatch Logs (30 days, no request bodies) | $0–$2 |
| Certificate | $0 |

**About $5 to $20 a month** for AWS hosting at low traffic.

That does not include Supabase, Stripe fees, Resend, or AI Gateway credits. Those bills continue. An older note guessed $40–$60 a month for a later move that also replaces the database, sign-in, and email. This stack does not do that.

## 9. What is still outside the AWS agreement

Patient identifiers still go only to Akute, not to the model. This stack does not add a destination for them.

| System | Still used for | Covered by the AWS agreement? |
| --- | --- | --- |
| Akute | The chart. Tasks, patients, labs. | No. Akute signs its own agreement. That part does not change. |
| Supabase | Accounts, membership rows, request rows. | No. Supabase signs a BAA on the Team plan plus the HIPAA add-on, not on the Pro plan. |
| Stripe | Card payment. The condition is not sent. | No. Ask Stripe whether this account's plan includes a signed BAA. |
| Resend | Physician heads-up mail and patient mail that the app already sends. | No. Confirm with Resend. It was still unconfirmed in the December 2026 review. |
| Vercel AI Gateway | Spry chat and Spry speech. | No. Bedrock is the eligible alternative. This stack does not switch. |
| Cloudflare Turnstile | The bot check. It does not receive chat text. | No. The free Cloudflare plan does not include a BAA. |
| xAI, if `XAI_API_KEY` or `GROK_API_KEY` is set | Optional direct speech. | No. |
| Upstash, if those two parameters are set | Shared rate-limit counts. | No. Leave them unset and the limits are counted per warm Lambda instead. |

## What is different from Vercel

- Spry needs `AI_GATEWAY_API_KEY`. There is no `VERCEL_OIDC_TOKEN` on AWS.
- The Vercel Firewall rule (60 requests a minute per IP on `/api`) is not in this stack. The limits inside the API still run. Without Upstash they are per warm Lambda, not global.
- The rate-limit IP is the `CloudFront-Viewer-Address` header, with the port removed. A forged `X-Forwarded-For` does not win. CloudFront overwrites that header.
- The API function URL is not signed with IAM. That signing replaces the patient's `Authorization` header and rejects POST bodies unless the caller sends `x-amz-content-sha256`. Browsers, Stripe, and Akute do not send that hash. The stack creates one random secret and CloudFront adds it on every API request. The API refuses a function URL call that does not have it. You do not paste this secret. Scheduled jobs call Lambda directly and do not use it. The function URL is not the public site address. Do not publish it.
- The two crons are EventBridge Scheduler invoking Lambda, not an HTTP call from Vercel. They still send `Authorization: Bearer CRON_SECRET`. The clocks stay UTC (`*/15 * * * *` and `0 14 * * *`).
- Spry streams from Lambda. CloudFront can buffer a streamed reply, so words may show up in larger chunks than on Vercel.
- Unknown pages are `404.html` with HTTP 404. API errors stay JSON.
- HTML can sit in the CloudFront cache for about a minute. Paths `vercel.json` marks immutable can sit for up to a year. Each deploy clears the cache.
- API error responses get the short security headers (nosniff, frame, referrer, permissions, HSTS). CloudFront does not run a viewer-response function when the origin returns 4xx or 5xx, so those responses may not include the long Content-Security-Policy. Successful pages include it.
- There is no per-branch preview URL. The API still allows the existing Vercel preview hosts, so the Vercel project can stay up.
- The first API call after a quiet period waits on a Lambda cold start, including the parameter read.
