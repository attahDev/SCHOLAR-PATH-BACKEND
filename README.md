# Pathfinder — a personalized education-opportunity matching engine

A backend for a platform that matches students against Master's programs and scholarships based on
their academic profile, budget, destination and funding needs — and explains every match instead of
returning a mystery score. Built test-first: 133 tests, all running in-memory (no database needed to
verify the logic).

**Live prototype (UI, sample data):** see `/prototype` — a single-file HTML app used to validate the
matching logic before it was ported to this backend.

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

## What's built vs. what's next

Built: reference data (grading systems, field taxonomy, 88 countries), entitlements, job queue,
catalog intake with field-level verification and deduplication, and the student profile module
(onboarding, GPA calculator with an append-only history, indicative GPA conversion, language tests,
documents, preferences, completeness scoring).

Not yet built: the decision/matching engine as backend code (it exists and is tested inside the HTML
prototype — see `/prototype` — and porting it is the next module), HTTP API layer, notifications,
and billing provider integration.

## Background

This started as a product spec (`docs/`) for a scholarship-discovery platform aimed at African
students applying to study in Europe. I used it as a project to practice specifying a non-trivial
system precisely enough that the resulting code could be tested against explicit, written rules
rather than "does this look right" — the fixtures in `test/` map directly to numbered rules in
`docs/decision-logic-v2.md`.
