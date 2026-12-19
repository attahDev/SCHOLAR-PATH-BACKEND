# Hosting ScholarPath for the beta

One API on Render (it also runs the background jobs), the database on Neon, the website on Vercel, email through Brevo. The order below matters, because each step needs a web address from the one before.

## What you need first

- GitHub access to both repos, and a domain you control if you want your own address and your own sender email.
- Accounts: Neon, Render, Vercel and Brevo. Optional: Groq (AI key) and Cloudflare R2 or AWS S3 (document uploads).
- Costs: the Render web service must be the paid Starter plan, about $7 a month, because free web services go to sleep after 15 minutes idle and the background jobs would stop with them. Render has no free background workers either, which is why the jobs run inside the web service here. Check the current free-plan limits and terms for Neon, Vercel and Brevo before you launch; in particular Vercel's free plan is meant for non-commercial use.

## Step 0. Put the code on GitHub

The commit history was rewritten, so each repo needs a force-push. The `--force-with-lease` form refuses if GitHub changed since the last fetch.

```
cd SCHOLAR-PATH-BACKEND
git push --force-with-lease origin main
git push origin --delete feat/billing-routes-fixes

cd ../SCHOLAR-PATH-FRONTEND
git push --force-with-lease origin main
git push origin --delete feat/react-app
```

## Step 1. Database (Neon)

1. Create a project. Pick the region closest to your users, and use the same part of the world for Render.
2. Copy the pooled connection string, the one with `-pooler` in the host. This is `DATABASE_URL`.
3. Turn on point-in-time backups if the plan offers them.

## Step 2. Email (Brevo)

1. Create a Brevo account. Under senders and domains, add your sending domain and add the DNS records Brevo shows you (they authenticate your mail). Wait until it shows as authenticated.
2. Add and verify the sender address you will send from, such as `hello@yourdomain.com`. Brevo will not send from an address that isn't registered and verified.
3. Create an API key under SMTP and API. This is `BREVO_API_KEY`.
4. Choose the sender line, for example `ScholarPath <hello@yourdomain.com>`. This is `EMAIL_FROM`. The address part must be the verified sender.

Check Brevo's current daily sending limit for your plan. Invites, confirmations and password resets all count towards it, so invite in small batches. If Brevo rejects requests because of IP restrictions, turn them off in its security settings, since Render's outgoing addresses can change.

## Step 3. Create the website project (Vercel), to learn its address

1. Import the frontend repo. Framework preset Vite, build command `npm run build`, output folder `dist`. These are detected automatically.
2. Do not deploy yet if it asks for environment variables, or deploy and expect it to be broken until Step 5.
3. Note the address, for example `https://scholarpath.vercel.app`. If you will use your own domain, add it here now and use that address below.

## Step 4. The API (Render)

1. New, Blueprint, pick the backend repo. It reads `render.yaml` and creates one web service named `scholarpath-api` on the Starter plan. The build runs the database migrations automatically.
2. Fill in the variables marked required in the table below.
3. When it is live, open `https://<your-api>.onrender.com/health`. It should say `{"status":"ok"}`. Then open `/features`. It should show `inviteOnly: true`, `beta: true` and `email: true`.

## Step 5. Point the website at the API (Vercel)

Set the three variables in the table below, then redeploy. These are baked in when the site is built, so any change needs a redeploy.

## Step 6. Create the first admin

Invite-only sign-up cannot create the first account. From the backend repo on your computer, after `npm install`:

```
DATABASE_URL='your-neon-string' npx tsx scripts/create-admin.ts you@yourdomain.com 'a-long-password-12-plus-characters'
```

## Step 7. Test it yourself before anyone else

1. Open the site and join the waitlist with a personal email. A confirmation email should arrive.
2. Sign in as the admin. Under Admin, Waitlist and invites, invite yourself. The invite email should arrive.
3. Register from the emailed link, finish the five setup steps, and look at your matches.
4. Send feedback from the footer, then read it in Admin, Feedback.
5. Sign out and use Forgot your password. The reset email should arrive and work.
6. Under Profile, download your data, then delete the test account.
7. Open the site on a phone and check the menu.

## Environment variables

### Render, the web service

| Variable | Needed | What to put |
| --- | --- | --- |
| `DATABASE_URL` | Required | The Neon pooled connection string. |
| `ALLOWED_ORIGINS` | Required | The website address, with no slash at the end, such as `https://scholarpath.vercel.app`. Several can be separated by commas. A wrong value shows up as the website failing with network errors. |
| `APP_URL` | Required | The same website address. It is used in invite and password reset links, and the API refuses to start in invite-only mode without it. |
| `BREVO_API_KEY` | Required | From Step 2. |
| `EMAIL_FROM` | Required | From Step 2. |
| `INVITE_ONLY` | Preset to `false` | Set to `true` so only people with an invite can register. While `false`, anyone with the link can sign up until `BETA_MAX` accounts exist. |
| `BETA_MAX` | Preset to `50` | Most accounts the beta allows. Raise it to let in the next group, or set it to `0` to close sign-up. |
| `BETA_PREMIUM_FREE` | Preset to `true` | Every user gets Premium limits for free while billing is off. |
| `RUN_JOBS` | Preset to `true` | Runs matching, alerts and the nightly digest inside this service. Leave it on, or matches never update. |
| `GROQ_API_KEY` | Optional | Turns on the AI features and lets the crawler read programme pages. Without it they are hidden. All AI in the product is Groq. An old `GEMINI_API_KEY` still works if no Groq key is set. |
| `GROQ_MODEL` | Optional | Defaults to `openai/gpt-oss-120b`. Use `openai/gpt-oss-20b` to spend less. |
| `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET` | Optional | Turn on document upload. `S3_ENDPOINT` is the host only. `S3_REGION` is optional and defaults to `auto`. |
| `PAYSTACK_SECRET_KEY`, `CHECKOUT_RETURN_URL` | Leave empty | Billing stays off until you set these. |

Render sets `PORT` itself. Do not set it.

### Vercel, the website

| Variable | Needed | What to put |
| --- | --- | --- |
| `VITE_API_URL` | Required | The API address from Step 4, with no slash at the end. |
| `VITE_COMPANY_NAME` | Required | The name of the organisation that runs ScholarPath. It appears in the privacy notice and terms. |
| `VITE_CONTACT_EMAIL` | Required | A monitored address, shown in the footer and legal pages. |

## Turning on documents and the AI later

Both are hidden in the app until their settings exist, so launch without them if you like.

- **AI:** get a key from console.groq.com/keys and set `GROQ_API_KEY`. Restart is automatic.
- **Documents:** create a bucket, set the four `S3_` variables, and add a CORS rule so browsers can upload:
  `[{"AllowedOrigins":["https://your-site"],"AllowedMethods":["PUT"],"AllowedHeaders":["content-type"],"MaxAgeSeconds":3600}]`

## Before the first invite goes out

- Load real opportunities with `scripts/import-catalog.ts` and verify each field under Admin. Until then the app only has sample data.
- Have a Nigerian data-protection lawyer read the privacy notice and terms, and make sure the services they name match what you actually use.
- Add an uptime check on `/health`.
- Invite in small batches and read the feedback inbox every day.

## When something goes wrong

| What you see | Likely cause |
| --- | --- |
| The website loads but every action fails | `ALLOWED_ORIGINS` does not match the website address exactly, or `VITE_API_URL` is wrong. Fix it and redeploy. |
| Invite or reset links point to localhost | `APP_URL` is wrong or missing. |
| No emails arrive | The Brevo sender or domain is not verified, or `EMAIL_FROM` is not the verified address. Render's logs show the Brevo error. |
| Matches never update, alerts never send | `RUN_JOBS` is not `true`, or the service is on the free plan and asleep. |
| API will not start | Render's logs. The message says which variable is missing. |
| First request after a quiet spell is slow | The service is on the free plan. Move it to Starter. |

## Adding a separate worker later

If you outgrow one service, create a Render background worker with start command `npx tsx src/worker.ts`, give it `DATABASE_URL`, `BREVO_API_KEY` and `EMAIL_FROM`, and set `RUN_JOBS` to `false` on the web service.

## AI limits and the crawler

The crawler's speed is set in `data/auto.json`. The defaults suit Groq's free plan, which allows about 8,000 tokens a minute and 200,000 tokens a day per model. One page read uses roughly 5,000 tokens, so the free plan covers about 40 reads a day.

| Setting | Free plan (default) | Paid plan |
|---|---|---|
| `programmesPerHour` | 2 | 300 |
| `aiPerDay` (0 = no limit) | 35 | 3000 |
| `pageChars` | 8000 | 16000 |
| `aiGapSeconds` (pause between reads) | 60 | 0 |
| `labelSchools` | false | true |

The crawler page shows how many reads have been used today. If Groq says the day's allowance is used up, the crawler stops reading until the next day.

## Official registers (monthly imports)

Programme lists come from official open data, with no AI calls: Australia's CRICOS register of courses (no key needed) and the US College Scorecard (free key from https://api.data.gov/signup, set as `COLLEGE_SCORECARD_API_KEY`). The crawler imports each one every 30 days, and the Schools and crawler page has an Import now button. Imported programmes go live with a source link to the official page, and their deadline (and any fee) is marked to be confirmed.

To check a register before trusting it, run a dry run on your own computer. It writes nothing:

```
npx tsx scripts/import-registers.ts cricos
COLLEGE_SCORECARD_API_KEY=your-key npx tsx scripts/import-registers.ts scorecard 2
```
