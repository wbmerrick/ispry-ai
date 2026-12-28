# AWS fast path: move the live free site (and Spry) under the AWS BAA

Why: today Spry's chat text passes through Cloudflare's free plan and Anthropic's
API, and neither has a signed BAA. This moves the whole free site to AWS, where
every piece is HIPAA eligible under the AWS BAA. The full member site
(docs/aws-migration.md) can follow later.

## What runs where

| Piece | AWS service | Replaces |
|---|---|---|
| Pages (`dist-free/`) | S3 (private) + CloudFront | Cloudflare Pages |
| Clean URLs, redirects, www → apex | CloudFront Function (`aws/guest/viewer-request.js`) | Cloudflare `_redirects` |
| Security headers (same CSP) | CloudFront response headers policy | Cloudflare `_headers` |
| `/api/spry`, waitlist, inquiries, counts | Lambda, response streaming (`aws/guest/handler.js`) | Pages Functions |
| Spry's model | Bedrock, Claude Sonnet 4.6 US inference profile first, then newer Sonnets, then Haiku | Anthropic API |
| Daily counts, waitlist, inquiries | DynamoDB `ispry-guest` (no chat text, hashed IPs only) | D1 |

Only CloudFront can call the Lambda: it adds a secret `x-origin-verify` header
(Secrets Manager `ispry/origin-verify`) and the Lambda refuses anything without it.
Lambda logs keep status codes and error names only, 30 days.

Estimated cost: $5–15/month plus Bedrock usage (similar to today's AI bill).

## Steps for Dr. Merrick (one time)

1. **AWS account** (as William B. Merrick, DO, PLLC): turn on MFA for the root
   user, accept the **AWS Business Associate Addendum** in AWS Artifact →
   Agreements, and set a $75 budget alert (Billing → Budgets). Region: **US East (Ohio) us-east-2**.
2. **Bedrock**: in us-east-2, open Amazon Bedrock → Model catalog → any Anthropic
   Claude model, and submit the one-time Anthropic use-case form.
3. **Deploy role**: in the AWS console, open **CloudShell** (the `>_` icon at the
   top), paste this, and press Enter. It creates the role GitHub uses to deploy,
   limited to iSpry's resources, with no stored keys:

   ```sh
   curl -fsSLo deploy-role.yaml https://raw.githubusercontent.com/wbmerrick/ispry-ai/refs/heads/cursor/ispry-ai-site/aws/deploy-role.yaml && aws cloudformation deploy --region us-east-2 --stack-name ispry-github-deploy --template-file deploy-role.yaml --capabilities CAPABILITY_NAMED_IAM
   ```

   If it says the GitHub OIDC provider already exists, add
   `--parameter-overrides CreateOidcProvider=false` and run it again.
4. **Send the 12-digit account ID** (top-right menu; not a secret). It goes in the
   repository variable `AWS_ACCOUNT_ID`, which switches on the deploy.

## What happens next (Claude)

- The **AWS deploy** workflow runs tests, builds the free site, deploys the stack
  `ispry-site`, uploads the pages, and smoke-tests the temporary
  `https://dxxxx.cloudfront.net` address: pages, the Spry check, one real Bedrock
  reply to a non-medical greeting, and the origin guard.
- ispry.ai keeps running on Cloudflare until cutover. Nothing changes for patients yet.

## Cutover (after the test address looks right)

1. In AWS Certificate Manager, region **us-east-1** (CloudFront needs it there),
   request a public certificate for `ispry.ai` and `www.ispry.ai` with DNS validation.
   Add the two CNAME records it shows in Cloudflare DNS (proxy **off**).
2. Send the certificate ARN; it goes in the repository variable `ISPRY_CERT_ARN`
   and the deploy adds the domain to CloudFront.
3. In Cloudflare DNS, point `ispry.ai` and `www` (CNAME) at the CloudFront address
   with the proxy **off (grey cloud)**, so Cloudflare only answers DNS and never
   sees traffic.
4. Copy the waitlist and inquiry rows out of D1 into DynamoDB, then pause the
   Cloudflare Pages project and remove `ANTHROPIC_API_KEY` from it.

Rollback before step 3 is doing nothing. After step 3, switch the DNS records back.

Not legal advice: have a healthcare attorney or HIPAA compliance service review
the setup before real patients use it.
