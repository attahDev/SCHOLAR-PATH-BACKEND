import type { Db } from "../db.js";
import { assertAdmin, audit, CatalogError, slugify } from "./common.js";
import { validateStaged } from "./validate.js";
import { dedupeKey, findPotentialDuplicates } from "./dedupe.js";
import { refreshStatus } from "./verification.js";
import { inheritForOpportunity } from "./school-policy.js";

const TIER: Record<string, number> = { university: 1, government: 2, scholarship_org: 3, admissions_portal: 4, intl_student_portal: 5, third_party: 6 };

export async function stageRecord(db: Db, a: { origin: "manual" | "import" | "scraper"; extracted: any; raw?: unknown; confidence?: number }): Promise<{ id: number; errors: string[] }> {
  const errors = await validateStaged(db, a.extracted);
  const r = await db.query(
    `insert into ingestion_staging (origin, source_url, raw_payload, extracted, extraction_confidence, validation_errors)
     values ($1,$2,$3,$4,$5,$6) returning id`,
    [a.origin, a.extracted?.source?.url ?? "", a.raw === undefined ? null : JSON.stringify(a.raw), JSON.stringify(a.extracted), a.confidence ?? null, JSON.stringify(errors)]);
  return { id: r.rows[0].id, errors };
}

export async function rejectStaged(db: Db, stagingId: number, adminId: string, note: string): Promise<void> {
  await assertAdmin(db, adminId);
  await db.query(`update ingestion_staging set status = 'rejected', reviewed_by = $2, reviewed_at = now(), review_note = $3 where id = $1 and status = 'pending'`, [stagingId, adminId, note]);
  await audit(db, adminId, "staging", stagingId, { rejected: note });
}

export async function publishStaged(db: Db, stagingId: number, adminId: string): Promise<{ opportunityId: number; possibleDuplicates: Array<{ id: number; title: string; similarity: number }> }> {
  await assertAdmin(db, adminId);
  const s = (await db.query(`select * from ingestion_staging where id = $1`, [stagingId])).rows[0];
  if (!s) throw new CatalogError("NOT_FOUND", "Staged record not found");
  if (s.status !== "pending") throw new CatalogError("INVALID_STATE", `Record is already ${s.status}`);
  const errors = await validateStaged(db, s.extracted);
  if (errors.length) throw new CatalogError("INVALID", "Record has validation errors", errors);
  const p = s.extracted;

  const countryIso = p.countryIso2 ?? p.university.countryIso2;
  const country = (await db.query(`select id from countries where iso2 = $1`, [countryIso])).rows[0].id;
  const field = (await db.query(`select id from fields where slug = $1`, [p.fieldSlug])).rows[0].id;

  const host = new URL(p.source.url).hostname;
  const src = (await db.query(
    `insert into sources (url, source_type, tier, domain, last_checked_at) values ($1,$2,$3,$4,now())
     on conflict (url) do update set last_checked_at = now() returning id`, [p.source.url, p.source.type, TIER[p.source.type], host])).rows[0].id;

  let universityId: number | null = null, providerId: number | null = null;
  if (p.university?.name) {
    const uCountry = (await db.query(`select id from countries where iso2 = $1`, [p.university.countryIso2 ?? countryIso])).rows[0].id;
    const slug = slugify(`${p.university.name}-${p.university.countryIso2 ?? countryIso}`);
    universityId = (await db.query(
      `insert into universities (slug, name, country_id, city, website, admissions_url, logo_url) values ($1,$2,$3,$4,$5,$6,$7)
       on conflict (slug) do update set city = coalesce(universities.city, excluded.city), website = coalesce(universities.website, excluded.website),
         admissions_url = coalesce(universities.admissions_url, excluded.admissions_url), logo_url = coalesce(universities.logo_url, excluded.logo_url) returning id`,
      [slug, p.university.name, uCountry, p.university.city ?? null, p.university.website ?? null, p.university.admissionsUrl ?? null, p.university.logoUrl ?? null])).rows[0].id;
  }
  if (p.providerName) {
    const ex = (await db.query(`select id from providers where name = $1 and country_id = $2`, [p.providerName, country])).rows[0];
    providerId = ex ? ex.id : (await db.query(`insert into providers (name, provider_type, country_id) values ($1,$2,$3) returning id`,
      [p.providerName, p.providerType ?? "other", country])).rows[0].id;
  }

  const key = dedupeKey(p.type, (universityId ?? providerId)!, p.degreeLevel, p.title);
  const exact = (await db.query(`select id from opportunities where dedupe_key = $1 and status <> 'archived'`, [key])).rows[0];
  if (exact) throw new CatalogError("DUPLICATE", `Same opportunity already exists (#${exact.id})`, { existingId: exact.id });
  const possibleDuplicates = await findPotentialDuplicates(db, { type: p.type, universityId, providerId, degreeLevel: p.degreeLevel, title: p.title });

  const officialTier = TIER[p.source.type] <= 5;
  const opp = (await db.query(
    `insert into opportunities (type, title, university_id, provider_id, country_id, field_id, degree_level, description, trust_tier,
       sponsored, sponsor_label, source_id, application_url, confidence, dedupe_key, created_by)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16) returning id`,
    [p.type, p.title.trim(), universityId, providerId, country, field, p.degreeLevel, p.description ?? null, officialTier ? "official" : "unverified",
     !!p.sponsored, p.sponsorLabel ?? null, src, p.applicationUrl ?? null, s.extraction_confidence, key, adminId])).rows[0].id;

  if (p.type === "program" && p.program) {
    const g = p.program;
    await db.query(`insert into program_details (opportunity_id, duration_months, tuition_amount, tuition_currency, tuition_period, language_of_instruction, delivery, study_mode, ects, application_fee, application_fee_currency, outline) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
      [opp, g.durationMonths ?? null, g.tuitionAmount ?? null, g.tuitionCurrency ?? null, g.tuitionPeriod ?? null, g.language ?? null, g.delivery ?? null, g.studyMode ?? null, g.ects ?? null, g.applicationFee ?? null, g.applicationFee != null ? g.applicationFeeCurrency : null, g.outline ?? null]);
  }
  if (p.type === "scholarship") {
    const g = p.scholarship, c = g.covers ?? {};
    await db.query(`insert into scholarship_details (opportunity_id, funding_type, amount, currency, amount_period, covers_tuition, covers_living, covers_accommodation, covers_travel, covers_insurance) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
      [opp, g.fundingType, g.amount ?? null, g.currency ?? null, g.amountPeriod ?? null, c.tuition ?? null, c.living ?? null, c.accommodation ?? null, c.travel ?? null, c.insurance ?? null]);
  }
  for (const r of p.requirements ?? [])
    await db.query(`insert into requirements (opportunity_id, kind, operator, value, strictness, original_text, source_id) values ($1,$2,$3,$4,$5,$6,$7)`,
      [opp, r.kind, r.operator ?? (r.kind === "eligible_nationalities" ? "in" : ">="), JSON.stringify(r.value), r.strictness ?? "hard", r.originalText ?? null, src]);
  for (const d of p.deadlines ?? [])
    await db.query(`insert into deadlines (opportunity_id, type, opens_on, closes_on, intake, round, rolling, note) values ($1,$2,$3,$4,$5,$6,$7,$8)`,
      [opp, d.type, d.opensOn ?? null, d.closesOn ?? null, d.intake ?? null, d.round ?? null, !!d.rolling, d.note ?? null]);

  await db.query(`update ingestion_staging set status = 'published', reviewed_by = $2, reviewed_at = now(), opportunity_id = $3 where id = $1`, [stagingId, adminId, opp]);
  await audit(db, adminId, "opportunity", opp, { created_from_staging: stagingId, possibleDuplicates: possibleDuplicates.map(d => d.id) });
  await refreshStatus(db, opp);
  await inheritForOpportunity(db, opp).catch(() => 0); // pick up the school's admissions rules, if it has been read
  return { opportunityId: opp, possibleDuplicates };
}
