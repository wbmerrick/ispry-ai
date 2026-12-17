# Moving iSpry's patient data to AWS

**Goal:** put every system that touches patient information under one HIPAA
Business Associate Agreement (AWS's, which is free), and cut hosting from about
$425/month to about $40–60/month.

Status: **Hosting stack is in the repo** (`docs/aws-deploy.md`, `aws/cdk/`).
That stack runs this site on AWS and keeps Supabase, Stripe, Resend, Turnstile,
and the Vercel AI Gateway. It does not move the database, sign-in, or the model.
Nothing has been deployed from this repo. The site keeps running on Vercel and
Cloudflare until you cut DNS over.

## Why

Billing and code review on 2026-12-06 found:

| What | Where it goes today | HIPAA agreement? |
|---|---|---|
| Patient accounts, intakes, requests, memberships | Supabase (Pro plan) | **No.** Supabase only signs on Team + HIPAA add-on (~$600+/mo) |
| Server code (chat, hand-off, labs, review) | Vercel functions | Yes, Vercel HIPAA add-on (~$350/mo) |
| Spry chat text | Vercel AI Gateway → Anthropic | **Unconfirmed** for the gateway path |
| Spoken replies | xAI (Grok TTS) | **No** |
| Patient emails (receipts, reminders) | Resend | **Unconfirmed** |
| Clinical record | Akute | Yes (Akute signs a BAA) |
| Card payments | Stripe | Payment processing; no clinical detail is sent |

The test patient data was deleted from Supabase on 2026-12-06. **Do not take
real patients until cutover.**

## Target design (all under the AWS BAA)

| Piece | AWS service | Replaces | Est. cost/mo |
|---|---|---|---|
| Website pages + same-origin `/api/*` | CloudFront + S3 | Vercel | $1–5 |
| Server code (the same `api/*.js` files) | Lambda (Node 22, response streaming) via `aws/lambda.js` | Vercel functions | <$1 |
| Database | DynamoDB (on-demand) | Supabase Postgres | <$2 |
| Patient sign-in | Cognito user pool | Supabase Auth | $0 (free tier) |
| Spry chat model | Bedrock (Claude) | Vercel AI Gateway | usage, similar to now |
| Spoken replies | Polly | xAI | <$1 |
| Email | SES | Resend | <$1 |
| Scheduled jobs | EventBridge Scheduler | Vercel cron | $0 |
| Secrets (Stripe, Akute, etc.) | Secrets Manager | Vercel env vars | ~$4 |
| Audit trail | CloudTrail | — | $0 |

The browser keeps talking to `ispry.ai`: CloudFront serves the pages and sends
`/api/*` to Lambda, so the site stays same-origin. All existing redirects and
security headers (CSP) move to CloudFront.

Akute stays the clinical record. Our own tables keep only what the app needs to
run: account, request and payment status, and Akute links.

## Phases

1. **Done: plan and Lambda adapter.** `aws/lambda.js` runs every `api/*.js` file
   on Lambda unchanged, including Stripe/Akute raw-body signatures, Spry
   streaming and the two scheduled jobs. Tested in `api/aws-lambda.test.js`.
2. **Hosting (done in this repo).** `aws/cdk/` is the AWS CDK app: S3,
   CloudFront, Lambda, EventBridge Scheduler, Systems Manager parameters, and
   a GitHub OIDC role. Checklist: [`docs/aws-deploy.md`](aws-deploy.md). The
   database, sign-in, model, and email moves below are still later work.
3. **Database layer:** replace the Supabase REST calls (13 files in
   `api/_lib/`) with one DynamoDB module, behind the same function names.
4. **Sign-in:** Cognito in `account.js`, `member.js` and `ops.js`; server checks
   in `session.js`. Same flows: email + password, and email code.
5. **AI, voice and email:** Spry on Bedrock Claude, voice on Polly, email on SES
   (domain verification uses DNS records at GoDaddy).
6. **Cutover:** test the full flow on a temporary AWS address, then point
   `ispry.ai` at CloudFront in GoDaddy DNS. Keep Vercel up for a week as a fallback,
   then cancel the Vercel HIPAA add-on and the Supabase project.

Rollback at any point before step 6 is "do nothing": Vercel is untouched.

## What the physician does

Follow [`docs/aws-deploy.md`](aws-deploy.md) for the hosting move: the AWS account, MFA, the agreement in AWS Artifact, the one-time deploy, the parameter names, the GitHub role, and DNS.

Bedrock model access and moving email to SES are the later phases in this file. They are not part of the hosting checklist, and this repo does not switch the model or the email path.

Not legal advice. Have a healthcare attorney or HIPAA compliance service review
the setup before real patients use it.
