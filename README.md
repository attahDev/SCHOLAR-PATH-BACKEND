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
```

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

Built: reference data, entitlements, job queue, catalog intake with field-level verification,
the student profile module, the matching/decision engine, saved opportunities, the application
tracker with readiness scoring, side-by-side comparison, and a thin HTTP API over all of it.

## Notifications (`src/notify/`)

- **Idempotent by construction.** Every notification is keyed by `(user, channel, type, entity,
  day_bucket)` with a real unique constraint, so a deadline reminder for the same threshold, a
  digest for the same ISO week, or a "new match" alert for the same opportunity can never be queued
  twice, no matter how many times the trigger runs. This caught a real, easy-to-miss bug during
  testing: Postgres treats `NULL <> NULL` even inside a unique index, so a digest's `entity_id`
  (which has no single entity) has to be an empty string, not `null`, or the uniqueness check
  silently does nothing and duplicates slip through.
- **WhatsApp is off by default**, per the product docs — it needs its own opt-in and business-API
  setup, so only email and in-app are on out of the box.
- **A daily send cap per channel** ties into the same "don't send generic spam" principle from the
  product docs; anything over the cap is recorded as `skipped`, not silently dropped or lost.
- **The digest only sends when there's something to report** — a quiet week produces no notification
  at all, rather than an empty "0 new opportunities" email.
- Delivery is behind a `Sender` interface so a real provider (SES, WhatsApp Business API) can be
  dropped in later without touching the trigger or queueing logic; tests use a `RecordingSender`.

## Authentication (`src/auth/`)

- **Passwords are hashed with scrypt** (salted, timing-safe comparison on verify), stored in a
  self-describing format (`scrypt$salt$hash`) so the algorithm can change later without breaking
  existing accounts.
- **Sessions are opaque bearer tokens.** Only a SHA-256 hash of the token is ever stored — a
  database leak alone can't be replayed as a working session.
- **Login failures are rate-limited per email**, not per IP, and — deliberately — a wrong password
  and a nonexistent email return the exact same error, so failed logins can't be used to enumerate
  which emails have accounts.
- **Changing your password logs out every other session**, including one an attacker might be
  holding.
- The HTTP API (`src/api/server.ts`) now requires a real `Authorization: Bearer <token>` on every
  route except `/health`, `/auth/register`, and `/auth/login` — the earlier `x-user-id` trusted
  header is gone.

## What's built vs. what's next

Built: reference data, entitlements, job queue, catalog intake with field-level verification,
the student profile module, the matching/decision engine, saved opportunities, the application
tracker with readiness scoring, side-by-side comparison, a thin HTTP API secured with real
password-based authentication, and the notification system.

Not yet built, by design (deferred, not forgotten): billing provider integration (Stripe or
similar), OAuth/Google sign-in (the `auth_provider` column already anticipates it), password-reset
flow, and the frontend proper (see SCHOLAR-PATH-FRONTEND, linked above).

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

**Still needed before this is a real deployment, not just a reachable one:**
- An object storage provider (R2/S3) for document uploads — `documents.storage_ref` is a bare
  string today, nothing writes an actual file to it yet.
- A real `Sender` implementation in `src/notify/sender.ts` (Resend/Postmark/SES) — the worker
  currently uses `RecordingSender`, which logs and sends nothing.
- Frontend work to actually call this API: SCHOLAR-PATH-FRONTEND's prototype matching logic runs
  entirely client-side on fake data and has no `fetch` calls to this backend at all yet.
