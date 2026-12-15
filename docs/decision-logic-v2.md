# Pathfinder: Data Model & Decision Logic (v2)

Aligned with the Education Decision Engine document. Supersedes v1. Tables not mentioned here carry over from v1 unchanged.

## 0. What changed from v1

| Area | v1 | v2 |
|---|---|---|
| Result shape | One match score plus a mixed status | **Eligibility** (its own field) plus **separate fit dimensions**. No standalone score in the UI |
| Statuses | Strong / Likely / Possible / Not Eligible / Unknown | Eligibility: Eligible / Potentially Eligible / Not Eligible / Unknown. Fit is rated High / Medium / Low per dimension |
| Verification | Per requirement row | **Per field**, with a Conflicting state, backed by `sources` and `verification_records` |
| Alternatives | Relaxed-requirement search | A dedicated **pathway engine** anchored on the user's goal program |
| Requirements | GPA, language, fields, nationality, documents | Adds **prerequisite subjects**, research experience, strictness levels |
| Comparison | Implicit ranking | Side by side, **never declares a best option** |
| Infrastructure | Cache table | Job queues and workers for matching, verification, notifications |

## 1. Rules that still hold
1. Unknown is a value, never a default.
2. Originals are never overwritten, and conversions are labelled.
3. Every fact carries provenance.
4. Fields of study live in a taxonomy.
5. Entitlements are data, not code branches.
6. Every result carries evidence that explains it.
7. Sponsored status never touches eligibility, fit or ranking.

## 2. Schema changes

### 2.1 Sources and verification (new)
| Table | Key fields |
|---|---|
| `sources` | id, url, source_type (`university`/`government`/`scholarship_org`/`admissions_portal`/`intl_student_portal`/`third_party`), tier (1 to 5, per the hierarchy), domain, first_seen_at, last_checked_at, status (`live`/`broken`/`moved`) |
| `verification_records` | id, entity_type, entity_id, **field_name**, value_snapshot, source_id, status (`verified`/`needs_verification`/`expired`/`conflicting`), verified_by, checked_at, note |
| `field_conflicts` | id, entity_type, entity_id, field_name, value_a, source_a, value_b, source_b, resolved_value, resolved_by, resolved_at |

Every critical field (tuition, deadline, each requirement value, funding amount) can hold its own verification record. The opportunity's headline verification status is derived from its fields. It is not stored separately. Ranking and eligibility read field-level status directly.

### 2.2 Requirements (extended)
Added to `requirements`:
- `strictness`: `hard` (blocks eligibility), `soft` (affects fit), `preferred`
- `verification_record_id`: links to the field-level status
- new `kind` values:

| kind | value example |
|---|---|
| `prerequisite_subjects` | `{"subjects":["calculus","linear_algebra","programming"],"min_credits":12}` |
| `research_experience` | `{"required":true,"type":"thesis_or_publication"}` |
| `min_degree_level` | `{"value":"bachelor"}` |
| `application_component` | `{"component":"research_proposal"}` |

New table `subject_taxonomy` (id, name, parent_id) and `course_subjects` (course_id, subject_id, confidence) map a student's courses to subjects. Prerequisite coverage is computed from that mapping. Without course-level data, coverage is `unknown`, never `unmet`.

### 2.3 Profile additions
- `preferences`: study_mode (`full_time`/`part_time`), delivery_pref (`on_campus`/`online`/`either`), available_funds_eur, monthly_living_budget_eur, career_interests
- `language_tests.type`: adds `cambridge`, `duolingo`, `other`
- `research_profile`: user_id, interests, has_proposal, supervisor_interests. Plus `publications` and `projects` tables
- `documents`: id, user_id, type, storage_ref, status (`uploaded`/`missing`/`expired`), uploaded_at, expires_at (passports and test scores expire)

### 2.4 Applications (extended)
`application_requirements`: application_id, requirement_id, status (`met`/`missing`/`in_progress`/`not_applicable`), linked_document_id, due_on. Created automatically when the user starts tracking an opportunity, so readiness and next actions come from real rows. Application statuses now: Saved, Interested, Preparing, Ready, Applied, Interview, Accepted, Rejected, Withdrawn.

### 2.5 Results (replaces `match_results`)
`decision_results`: user_id, opportunity_id, profile_version, config_version, computed_at, and:
- `eligibility` (enum), `eligibility_detail` (JSON of per-requirement outcomes)
- `fit` (JSON: academic, financial, funding, language, geographic, each with `score`, `band`, `confidence`, `state`)
- `readiness` (JSON: percent plus missing items)
- `rank_key` (internal composite, used only for sorting)
- `evidence` (JSON array of reason objects)

### 2.6 Platform tables
`jobs` (type, payload, status, attempts, run_at), `data_exports` (user_id, requested_at, ready_at, file_ref), `events` (user_id, type, entity, at) for the success metrics, including `first_useful_opportunity_at` on `users`.

## 3. Decision logic

### 3.1 Pipeline
```
profile change / opportunity change
        ↓
job queue → decision worker
        ↓
1. hard filters (exclusions, degree level, expired)
2. eligibility (per requirement, three-state)
3. fit dimensions (five, independent)
4. readiness (from application_requirements or projected)
5. evidence generation
6. store decision_result
        ↓
dashboard reads cached results
```
Recompute is async. The dashboard never triggers scoring inside a web request. It shows the cached result and a "refreshing" state if the profile version is stale.

### 3.2 Eligibility

**Step 1: evaluate each requirement** into `met` / `unmet` / `unknown`, plus the **verification status of the requirement's own field**.

**Step 2: apply field status.**
- `verified` uses the outcome as evaluated
- `needs_verification` or `expired`: an `unmet` result is downgraded to `unknown` (we don't reject on unverified data), and a `met` result is marked "unconfirmed"
- `conflicting`: the outcome becomes `unknown` and the UI shows the conflict

**Step 3: aggregate over hard requirements only.**

| Eligibility | Rule |
|---|---|
| **Not Eligible** | At least one hard requirement is `unmet` on verified data |
| **Eligible** | Every hard requirement is `met` on verified data |
| **Potentially Eligible** | No verified `unmet`, at least one hard requirement `met`, and the rest `unknown` or unconfirmed |
| **Unknown** | No hard requirement could be evaluated |

Soft and preferred requirements never change eligibility. They affect fit dimensions and produce warnings.

**GPA comparison** follows v1: same scale, then classification ordinal, then a conversion rule, then indicative proportional conversion. An indicative result within ±5% of the threshold is `unknown`.

**Prerequisite subjects:** `met` if the mapped coverage meets the requirement, `unmet` only if course data is present and coverage is clearly below it, and `unknown` when there's no course data.

### 3.3 Fit dimensions
Five dimensions, each 0 to 100 with a band (High 75+, Medium 50 to 74, Low below 50) and a confidence (`high`/`medium`/`low`, from how much of the input was verified).

| Dimension | Inputs | Formula |
|---|---|---|
| **Academic fit** | Field relation weight, degree background, prerequisite coverage, GPA headroom over the threshold | 60% relation weight plus 25% prerequisite coverage plus 15% headroom. Missing parts are dropped and renormalized |
| **Financial fit** | Net annual cost against the annual budget, with available funds as a secondary check | Same cost formula as v1. Only verified funding reduces the cost used |
| **Funding fit** | Funding type against the user's preference | Same matrix as v1 |
| **Language fit** | Test against requirement, English-medium acceptance | Same bands as v1 |
| **Geographic fit** | Preferred, acceptable and excluded countries, plus study mode | Preferred 100, acceptable 70, neutral 40, anywhere 100 |

If a dimension has no usable input, it is shown as **"Not enough data"**, not as a number.

### 3.4 Internal ranking key
```
rank_key = tier(eligibility) × 1000
         + Σ(weight_d × fit_d) / Σ(weights of dimensions with data)
         + urgency (≤5) + verification (≤5) + freshness (≤3)
```
Tiers: Eligible 3, Potentially Eligible 2, Unknown 1, Not Eligible 0. Weights come from `matching_config` (default 30/25/15/15/10/5 mapped to academic, course-in-academic, geographic, financial, funding, language) and are versioned. Sponsored is excluded from the formula. Learned behaviour (views, saves) can adjust ordering within an eligibility tier only. It can never change the tier.

**UI rule:** `rank_key` decides sort order and is never displayed. The interface shows Eligibility plus the fit bands. The Free tier shows all five bands. Premium adds the underlying numbers, the breakdown and the evidence detail.

### 3.5 Evidence and explanations
Each reason is a structured object:
```
{ code, polarity (positive|warning|negative), text_template,
  user_value, required_value, requirement_id, source_id, verification_status }
```
Examples: `GPA_MEETS_MIN`, `GPA_BELOW_MIN`, `PREREQ_GAP`, `NATIONALITY_ELIGIBLE`, `LANG_PROOF_UNCONFIRMED`, `FUNDING_COMPAT_UNKNOWN`.
- "Why am I seeing this?" renders the positive and warning reasons
- "Why not?" renders the negative reasons as *Required* against *Your record*, each with its source link
- A reason without a source id is not shown as fact, and the UI labels it "Information not verified"

### 3.6 Pathway engine
Input: the user's goal (a field, or a specific program) and their profile. Output: a ranked set of routes.

```
1. Anchor: the goal opportunity or field
2. If eligible or potentially eligible → return it as Route A
3. If not eligible:
   a. Identify the blocking requirements
   b. Candidate set = opportunities with:
        field_relation(goal, candidate.field) ≥ 0.6
        eligibility ≠ Not Eligible
        all user exclusions respected
   c. Score each candidate: closeness to the goal (relation weight),
      eligibility tier, financial fit, funding fit
   d. Attach "why this route" evidence:
        what it shares with the goal
        which blocking requirement it avoids
        what it trades off (cost, country, intake)
4. Return up to 6 routes, grouped as
   Same goal, different school | Related program | Prerequisite-first route
```
The "prerequisite-first route" is offered when the block is a prerequisite gap. It lists the missing subjects and any bridging programs in the catalog. No route is presented as guaranteed. Each carries its eligibility label.

### 3.7 Readiness
```
readiness = Σ(weight_i × status_i) over application_requirements
```
Documents and language evidence weigh most, then references, SOP, CV and research proposal. `status_i` is 1 for met, 0.5 for in progress, 0 for missing. Expired documents count as missing. Before the user tracks an opportunity, readiness is projected from the profile. Output includes a **next actions** list ordered by deadline and effort.

### 3.8 Comparison
Inputs: 2 to 3 opportunities. Rows: tuition, living estimate, estimated total, academic requirement, funding, deadlines, eligibility, the five fit bands, language, intake.
- Missing values display as "No published cutoff" or "Not provided", never blank or zero
- Each row shows its source status on hover
- The interface shows no winner, no "best", no total score
- An optional Premium note lists trade-offs in plain text (for example, "A costs less, B has stronger funding but a tighter deadline")

## 4. Async architecture

| Queue | Worker | Trigger |
|---|---|---|
| `decision` | Recompute decision_results | Profile change, opportunity change, config change |
| `ingest` | Extract, normalize, dedupe into staging | Import, scheduled crawl |
| `verify` | Re-check sources, mark expiry and conflicts | Nightly per source tier |
| `notify` | Build and send email, WhatsApp, in-app | New eligible match, deadline schedule, weekly digest |
| `digest` | Weekly personalized report | Scheduled |
| `export` | Generate user data exports | User request |

Rules: webhook handlers only verify the signature, store the event and enqueue. Jobs are idempotent and retry with backoff. Scoring never runs inside a request.

Suggested MVP infrastructure: Postgres, Redis for queues and cache, and a managed search index (Meilisearch or Typesense) once the catalog passes a few thousand records.

## 5. Notification triggers
- New opportunity with eligibility of Eligible or Potentially Eligible and academic fit of Medium or above, matching the user's saved criteria
- Saved application deadline at T-30, 14, 7, 3, 2 and 1 days, per the user's settings
- An application with an unmet requirement close to its deadline
- A saved opportunity whose data changed (deadline, requirement, funding) or expired

All are rate-limited per user per day, and users control the channels.

## 6. Metrics events
Track from day one: `signup`, `profile_step_completed`, `profile_complete`, `first_decision_viewed`, `first_useful_opportunity` (an Eligible or Potentially Eligible result the user views or saves), `saved`, `application_started`, `application_submitted`, `outcome_reported`, `report_submitted`, `paywall_shown`, `upgrade_started`, `upgrade_completed`. Headline metric: **time from signup to first useful opportunity**.

Data-quality metrics computed from `verification_records` and `sources`: verification rate, stale rate, broken-source rate, conflicts open, time to correction.

## 7. Testing requirement
Before building UI on this, create a fixture set of **25 hand-labelled student and opportunity pairs** covering at least these cases:
- Eligible on verified data
- Below the GPA threshold on verified data (Not Eligible)
- Below the threshold on unverified data (Potentially Eligible)
- Within ±5% on an indicative conversion (Unknown)
- Conflicting deadline
- Missing prerequisite course data
- English-medium degree, acceptance unverified
- Fully funded but nationality excluded
- User excludes the country
- Sponsored opportunity ranked against an organic one

The engine must reproduce every label. This is the acceptance test for the matching logic.

## 7.1 Refinements after the first full review

Behaviour now implemented that the sections above leave open:
- **Hard filters** run before scoring and mark a result `excluded_reason` (`country`, `field`, `degree_level`, `deadline_passed`). Excluded results are stored, ranked below everything, and hidden from the dashboard, pathways and alerts. The opportunity page still opens and says why.
- **Degree level** is judged from what the student holds (completed) or is enrolled in, never from what they want to study. A degree still in progress is `unknown`, not `met`.
- **Eligible degree fields** are checked against the student's degree background only. A chosen target field never counts as a qualification.
- **Language proof** requirements (IELTS, TOEFL, English-medium) are treated as alternatives: any one met is enough, all unmet is `unmet`, otherwise `unknown`. Language fit takes the best of them.
- **Not enough data** is returned for Financial (no budget or funds), Geographic (no country preference and not "anywhere") and Language (no published test requirement).
- **Cost** uses the sum of living components, taken from opportunity-specific rows if any, else the country rows. Amounts are euros per year. When no living data exists the result is labelled `tuition_only` and the UI says so.
- **Over budget** caps Financial fit at Medium for a modest overage and falls to Low as the overage grows.
- **Ranking** uses the configured weights (academic plus course carry one weight), a verification bonus of up to 5 for verified hard requirements, and an urgency bonus only for deadlines that are still ahead.
- The fixture set lives in `test/labelled.test.ts` (55 labelled checks) and is the acceptance test for all of the above.

## 8. Still needed from you
1. **Destination countries for launch.** The Nigeria-first focus is settled, but which 2 to 3 destinations do we seed first?
2. **Stack:** Postgres and TypeScript by default. Confirm or change.
3. **Base currency:** EUR assumed, with NGN shown as a convenience conversion. Confirm.
4. **Free tier caps:** keep 5 recommendations a week, or uncapped during beta?
5. **First data batch:** roughly how many verified records can be entered by hand, and by whom?
