# Free hosting until launch (Cloudflare Pages, no credit card)

Until iSpry opens to patients in January 2027, the site runs as a free
"Opening January 2027" version on Cloudflare Pages:

- Every page stays up: home, pricing, FAQ, legal, and all city and condition pages.
- **Spry runs the full intake with no account** (Dec 12, 2026): same rules as the main
  site (chart facts, summary, education). It ends with **Copy my summary**, **Book a
  $75 visit** (the Akute patient portal) and **Become a member** ($125 Stripe link).
  The patient pastes the summary when booking; nothing goes to Akute automatically
  and nothing from the chat is stored. Emergencies get the 911/988 screen before any
  AI call. Voice is off (it needs the paid speech route).
- Sign-in, the patient pages and the Ops page are not included.
- Tracked links (`?src=`) keep counting.
- The employer and physician inquiry forms still work.
- Cost: **$0**, and no card is needed on Cloudflare's free plan.

How it's built:
- `scripts/build-free-site.mjs` builds the site from `public/`. The Vercel version is unchanged, so going back to it later is easy.
- `functions/api/` holds the free server code: waitlist, tracking and the inquiry forms.
- Data is kept in a free Cloudflare D1 database (`cloudflare/schema.sql`).

No health information is collected in this version. **Patient care must not
start on it.** Before the first real patient, move to the HIPAA-covered setup in
`docs/aws-migration.md`.

## One-time setup (~30 minutes)

### 1. Create the Cloudflare account
1. Go to **dash.cloudflare.com/sign-up** and sign up with email and password. No card is needed.
2. Verify your email.

### 2. Create the database
1. In the left menu, go to **Storage & Databases → D1 SQL Database → Create**.
2. Name it `ispry` and click **Create**.
3. Open it, click **Console**, paste everything from `cloudflare/schema.sql`, and click **Execute**.

### 3. Connect the site
1. Go to **Workers & Pages → Create → Pages → Connect to Git**.
2. Connect GitHub and pick the **wbmerrick/ispry-ai** repository.
3. Use these settings:
   - **Project name:** `ispry-ai`
   - **Production branch:** `cursor/ispry-ai-site`
   - **Framework preset:** None
   - **Build command:** `node scripts/build-free-site.mjs`
   - **Build output directory:** `dist-free`
   - **Environment variable:** `NODE_VERSION` = `22`
4. Click **Save and Deploy**. After a minute, the site is live at `https://ispry-ai.pages.dev`.
5. Connect the database:
   - Go to the project's **Settings → Bindings → Add → D1 database**.
   - Set **Variable name** to `DB` and **D1 database** to `ispry`, then save.
   - Go to **Deployments → ⋯ → Retry deployment** on the newest deployment.

### 4. Point ispry.ai at Cloudflare (moves DNS from GoDaddy, free)
1. In Cloudflare, click **Add a domain**, enter `ispry.ai` and choose the **Free** plan.
2. Cloudflare copies your existing DNS records. **Check that any email records (MX, TXT) came across.**
3. Cloudflare shows two nameservers. In GoDaddy, go to **My Products → ispry.ai → DNS → Nameservers → Change → "I'll use my own nameservers"**, paste both, and save.
4. When Cloudflare says the domain is active (usually within an hour), connect the domain to the site:
   - Go to the Pages project → **Custom domains → Set up a domain**.
   - Add `ispry.ai`, then add `www.ispry.ai` too.

### 5. Stop the paid services
- **Vercel:** settle the blocked balance, then remove the HIPAA add-on, Pro and Token Pass, or delete the project. The free site replaces it.
- **Supabase:** downgrade the organization to **Free**. It isn't used by the free site.

## Turn on Spry (the AI chat)

Spry calls Anthropic's API directly. Cloudflare only passes the chat through; no
Cloudflare AI model is used, and nothing from the chat is stored or logged.

1. **Get an API key:** sign in at **console.anthropic.com → API keys → Create key**.
   Under **Billing**, add a card and set a monthly spend limit (for example $25).
2. **Add it to the site:** Cloudflare → **Workers & Pages → ispry-ai → Settings →
   Variables and Secrets → Add**. Type **Secret**, name `ANTHROPIC_API_KEY`, paste the
   key, and save it for **Production** (and Preview, to test a branch first).
3. **Usage table:** created automatically on the first chat (`spry_usage`, daily
   turn counts only, never chat text). It is also in `cloudflare/schema.sql`.
4. **Redeploy:** Deployments → ⋯ → Retry deployment on the newest one.
5. **Check:** open `https://ispry.ai/api/spry?check=1`. It should say
   `"ai_key_set":true,"database":true`.

Limits (optional variables): `SPRY_DAILY_PER_IP` (default 60 turns a day per visitor),
`SPRY_DAILY_TOTAL` (default 1,500 turns a day for the whole site), `SPRY_MODEL`.
A typical chat is about 10 turns and a few cents.

Before relying on Spry for real patients, sign Anthropic's BAA or move to the
HIPAA-covered setup in `docs/aws-migration.md`. The preview asks people not to type
identifiers and keeps nothing, but symptoms still pass through Anthropic.

## Seeing the waitlist
1. Go to Cloudflare **D1 → ispry → Console**.
2. Run:

```sql
select email, city, source, created_at from waitlist order by created_at desc;
```

3. Use the export button to download a spreadsheet.

These queries show tracked-link counts and inquiries:

```sql
select source, stage, sum(count) from source_daily group by 1, 2 order by 3 desc;
select kind, name, email, details, created_at from interest order by created_at desc;
```
