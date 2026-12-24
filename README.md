# Pathfinder — a personalized education-opportunity matching engine

A backend for a platform that matches students against Master's programs and scholarships based on
their academic profile, budget, destination and funding needs — and explains every match instead of
returning a mystery score. Built test-first: 265 tests, all running in-memory (no database needed to
verify the logic).

**Frontend repo:** https://github.com/attahDev/SCHOLAR-PATH-FRONTEND — includes the original HTML
prototype used to design and validate the matching logic before it was ported here.

## Why this exists

Most scholarship sites are directories: search and hope. This engine instead asks "given who you are,
what you've studied, and what you can afford, what's actually realistic for you?" — and is explicit
about the difference between **eligibility** (do you meet the published requirements) and **fit** (how
well does this match your preferences), because conflating the two either overpromises admission or
hides good options behind a discouraging low score.

## Design principles this codebase follows

- **Unverified data can never reject someone.** A requirement that looks unmet on unverified data
  becomes "unknown", not "not eligible". Only verified facts can disqualify a candidate.
  See `src/catalog/verification.ts` and the eligibility rules in `docs/decision-logic-v2.md`.
- **Original records are never overwritten.** GPA history is append-only (`gpa_records.superseded_by`);
  a scale conversion is stored alongside the original, always labelled "indicative" unless a verified
  official methodology exists.
- **Every fact has a source and an age.** Requirements, deadlines, and cost figures carry
  `source_id` and a per-field verification status (`verified` / `needs_verification` / `expired` /
  `conflicting`), derived bottom-up into the record's overall status — never set by hand.
- **Entitlements are data, not `if (plan === 'premium')` scattered through the app.** One function,
  `can(db, userId, FEATURE_X)`, is the only place that checks a plan.
- **Nothing reaches the catalog un-staged.** Manual entry, CSV import, and (future) scrapers all go
  through the same validation and staging path — `src/catalog/staging.ts`.

## Structure

```
db/migrations/        Numbered, forward-only SQL. Applied once, in order, tracked in schema_migrations.
src/entitlements.ts    Free/Premium plan gating, usage limits, grace periods on failed payments
src/jobs.ts            Postgres-backed job queue (SKIP LOCKED), retry with backoff
src/webhooks.ts        Idempotent billing webhook storage
src/catalog/           Opportunity intake: validate -> stage -> publish (draft) -> verify -> activate
src/profile/           Student profile: onboarding, education, GPA calculator/converter, language,
                        documents, preferences, profile completeness scoring
test/                  Three suites (foundations, catalog, profile), 133 cases total
docs/                  Product and architecture specs written before the code
```

## Running it

```bash
npm install
npm test                              # everything, in-memory, no setup required
DATABASE_URL=postgres://... npm run migrate   # apply to a real Postgres instance
npm run dev                           # whole API on :3000, embedded database in .devdata, sample data, job runner included
```

To load catalog records you have sourced, copy `data/catalog-template.json`, fill it in, and run
`npx tsx scripts/import-catalog.ts yourfile.json` (add `DEV_DB=.devdata` to load the dev database). Records land as pending
imports with their validation errors, never published. Verify each field under Admin before activating. Where the reference
data comes from, and how good it is, is in `docs/data-sources.md`.

`npm run dev` seeds a few clearly labelled sample opportunities and an admin (`admin@dev.local` / `dev-admin-pass-1`).
Password reset emails print to the console. Run the frontend next to it with `VITE_API_URL=http://localhost:3000`.

## The matching engine (`src/decision/`)

This is the core of the product, ported from the HTML prototype (see SCHOLAR-PATH-FRONTEND) to real backend code
against the real schema. The design choices it encodes:

- **Eligibility and fit are computed separately and never collapsed into one score.**
  `computeDecision()` returns an `eligibility` label (`Eligible` / `Potentially Eligible` /
  `Not Eligible` / `Unknown`) and five independent `fit` dimensions (Academic, Financial, Funding,
  Language, Geographic), each with its own band and confidence. A single ranking number exists
  internally (`rankKey`) purely for sorting — it is never meant to be shown to a user as "your match %".
- **Verification gates every requirement outcome.** A requirement that looks *unmet* on data that
  hasn't been verified becomes `unknown`, not a rejection — see `gateByVerification()` in
  `requirements.ts`. Only a verified fact can produce `Not Eligible`.
- **Funding is only subtracted from cost once it's verified** (`computeNetCost()` in `fit.ts`) —
  an unverified scholarship amount is visible to the user but doesn't quietly lower the price.
- **The pathway engine (`pathways.ts`) never returns a dead end.** If the goal opportunity is
  `Not Eligible`, it searches related, currently-active opportunities and returns only ones that
  are themselves eligible, each labelled with why it's a plausible alternative.
- 33 integration tests build real students, requirements and verification states end-to-end and check
  the engine against specific, numbered expectations (`test/decision.test.ts`) — including two real
  bugs the tests caught: a partial-preferences update silently nulling out a saved budget, and a test
  fixture whose GPA threshold accidentally fell inside the "indicative conversion" tolerance band.

## What's built vs. what's next

Built: reference data (grading systems, field taxonomy, 88 countries), entitlements, job queue,
catalog intake with field-level verification and deduplication, the student profile module, and the
matching/decision engine described above.

## The application layer (`src/apps/`, `src/api/`)

- **Saved opportunities respect the Free plan's cap** via the same `consume()` from `entitlements.ts`
  used everywhere else -- saving is a no-op if already saved, and the limit is only spent on a
  genuinely new save, tested by exhausting a Free user's 10-save lifetime limit and confirming the
  11th is rejected with `LIMIT_REACHED`.
- **The application tracker builds its checklist from the opportunity's own requirements** (documents,
  language tests) plus the always-needed core documents, checked against the student's real uploads
  and test scores at the moment tracking starts, and can be refreshed after a new upload.
- **Readiness has two modes**: `readinessForApplication()` reads a tracked application's checklist;
  `projectedReadiness()` computes the same thing for an opportunity the student hasn't started
  tracking yet, with no database row required, per decision-logic-v2 §3.7.
- **Comparison never declares a winner.** Missing data reads "Not provided" or "No published cutoff",
  never a blank cell or an invented number.
- **The HTTP layer is intentionally thin** — no framework, no ORM, `x-user-id` header standing in for
  real auth. Every route handler is a few lines wrapping a tested function; the 13 API tests spin up
  a real server on an ephemeral port and hit it with `fetch`, checking status codes (401 with no user,
  400 on bad input, 404 on missing resources) rather than just "it returns 200".

## What's built vs. what's next

Built: reference data, entitlements, job queue, catalog intake with field-level verification (and an
admin review screen for it), the student profile module, the matching/decision engine, saved
opportunities and saved searches with alerts, the application tracker with readiness scoring,
side-by-side comparison, a thin HTTP API with password authentication and password reset, the
notification system, Paystack billing, user problem reports, product metrics events, document
upload through S3-compatible storage, and a Groq-backed advisor and school-page reader.

Not built yet: Google sign-in (the `auth_provider` column already anticipates it), WhatsApp delivery,
the data-quality metrics from the spec (verification rate, stale rate), and real catalog data.

## Background

This started as a product spec (`docs/`) for a scholarship-discovery platform aimed at African
students applying to study in Europe. I used it as a project to practice specifying a non-trivial
system precisely enough that the resulting code could be tested against explicit, written rules
rather than "does this look right" — the fixtures in `test/` map directly to numbered rules in
`docs/decision-logic-v2.md`.

## Deploying (Render + Vercel + Neon)

This backend needs **two** Render services, both pointed at the same Neon database:
1. **Web service** (`src/serve.ts`) — the HTTP API.
2. **Background worker** (`src/worker.ts`) — processes the job queue (profile changes trigger a
   decision recompute here, not inline in the request) and runs the nightly notification sweep.
   Without this running, saved profile edits never actually get re-matched.

`render.yaml` defines both. On Render: New → Blueprint → point at this repo. Then set `DATABASE_URL`
on both services (use Neon's **pooled** connection string — the host has `-pooler` in it) and
`ALLOWED_ORIGINS` on the web service (your Vercel URL, e.g. `https://pathfinder.vercel.app`).

The web service's build step runs `npm run migrate` automatically, so schema changes ship on deploy.

**Environment variables**

| Service | Variable | What it does |
| --- | --- | --- |
| web, worker | `DATABASE_URL` | Neon pooled connection string |
| web | `ALLOWED_ORIGINS` | Frontend URL(s), comma separated |
| web | `APP_URL` | Frontend base URL, used in password reset links |
| web | `INVITE_ONLY`, `BETA_PREMIUM_FREE`, `RUN_JOBS` | Invite-only sign-up, free Premium limits during the beta, and running the background jobs inside the web service |
| web | `PAYSTACK_SECRET_KEY`, `CHECKOUT_RETURN_URL` | Billing |
| web, worker | `BREVO_API_KEY`, `EMAIL_FROM` | Email through Brevo. Without them nothing is delivered and a warning is logged |
| web | `GROQ_API_KEY`, `GROQ_MODEL` | Advisor and the crawler's page reading. Without `GROQ_MODEL` the advisor uses `openai/gpt-oss-120b` then `openai/gpt-oss-20b`, and the crawler adds `qwen/qwen3.8-27b`. Each takes over when the one before hits its daily limit. Without a key the advisor routes return 503 and the crawler cannot read programme pages. `GEMINI_API_KEY` still works as a fallback when no Groq key is set |
| web | `GEMINI_API_KEY`, `GEMINI_BUDGET_USD`, `GEMINI_DAILY_USD` | Optional paid backup for the crawler once Groq is used up. `GEMINI_BUDGET_USD` is the all-time total this app may spend (default 2, 0 turns it off). `GEMINI_DAILY_USD` defaults to the same as the total. Spend is an estimate kept in `app_flags` under `gemini_spend` |
| web | `S3_ENDPOINT`, `S3_BUCKET`, `S3_KEY`, `S3_SECRET`, `S3_REGION` | Document storage (R2 or S3). `S3_ENDPOINT` is the host only. The bucket needs a CORS rule allowing PUT from the frontend origin. Without these, upload routes return 503 |

**Still needed before this is a real deployment, not just a reachable one:** real catalog data,
and the bucket CORS rule above.
