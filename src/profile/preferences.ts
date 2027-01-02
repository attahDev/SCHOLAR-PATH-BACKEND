import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

export interface PreferencesInput {
  targetDegreeLevel?: string; studyMode?: string; deliveryPref?: string; fundingPref?: string;
  maxTuitionEur?: number; maxAnnualTotalEur?: number; availableFundsEur?: number; monthlyLivingBudgetEur?: number;
  anywhere?: boolean; careerInterests?: string; workYears?: number; startBy?: string; englishTestOn?: string;
}
const FUNDING = ["full_only", "full_pref", "partial_ok", "waiver_ok", "self", "no_preference"];

export async function setPreferences(db: Db, userId: string, p: PreferencesInput): Promise<void> {
  await assertOwner(db, userId);
  if (p.fundingPref && !FUNDING.includes(p.fundingPref)) throw new ProfileError("INVALID", `Unknown fundingPref ${p.fundingPref}`);
  if (p.workYears != null && !(p.workYears >= 0 && p.workYears <= 60)) throw new ProfileError("INVALID", "Years of work experience must be between 0 and 60");
  for (const d of [p.startBy, p.englishTestOn]) if (d && !(/^\d{4}-\d{2}-\d{2}$/.test(d) && !isNaN(Date.parse(d)))) throw new ProfileError("INVALID", "Dates must look like 2027-09-01");
  await db.query(
    `insert into preferences (user_id, target_degree_level, study_mode, delivery_pref, funding_pref, max_tuition_eur, max_annual_total_eur, available_funds_eur, monthly_living_budget_eur, anywhere, career_interests, work_years, start_by, english_test_on)
     values ($1,$2,$3,$4,coalesce($5,'no_preference'),$6,$7,$8,$9,coalesce($10,false),$11,$12,$13,$14)
     on conflict (user_id) do update set
       target_degree_level = coalesce($2, preferences.target_degree_level), study_mode = coalesce($3, preferences.study_mode),
       delivery_pref = coalesce($4, preferences.delivery_pref), funding_pref = coalesce($5, preferences.funding_pref),
       max_tuition_eur = coalesce($6, preferences.max_tuition_eur), max_annual_total_eur = coalesce($7, preferences.max_annual_total_eur), available_funds_eur = coalesce($8, preferences.available_funds_eur),
       monthly_living_budget_eur = coalesce($9, preferences.monthly_living_budget_eur),
       anywhere = coalesce($10, preferences.anywhere), career_interests = coalesce($11, preferences.career_interests),
       work_years = coalesce($12, preferences.work_years), start_by = coalesce($13, preferences.start_by), english_test_on = coalesce($14, preferences.english_test_on)`,
    [userId, p.targetDegreeLevel ?? null, p.studyMode ?? null, p.deliveryPref ?? null, p.fundingPref ?? null,
     p.maxTuitionEur ?? null, p.maxAnnualTotalEur ?? null, p.availableFundsEur ?? null, p.monthlyLivingBudgetEur ?? null, p.anywhere ?? null, p.careerInterests ?? null, p.workYears ?? null, p.startBy || null, p.englishTestOn || null]);
  await touchProfile(db, userId);
}

export async function setFieldPreferences(db: Db, userId: string, fieldSlugs: string[], role: "primary" | "related" | "excluded"): Promise<void> {
  await assertOwner(db, userId);
  for (const slug of fieldSlugs) {
    const f = (await db.query(`select id from fields where slug=$1`, [slug])).rows[0];
    if (!f) throw new ProfileError("NOT_FOUND", `Unknown field ${slug}`);
    await db.query(`insert into pref_fields (user_id, field_id, role) values ($1,$2,$3) on conflict (user_id, field_id) do update set role=$3`, [userId, f.id, role]);
  }
  await touchProfile(db, userId);
}

export async function setLocationPreferences(db: Db, userId: string, countryIso2: string[], role: "preferred" | "acceptable" | "excluded"): Promise<void> {
  await assertOwner(db, userId);
  for (const iso of countryIso2) {
    const c = (await db.query(`select id from countries where iso2=$1`, [iso])).rows[0];
    if (!c) throw new ProfileError("NOT_FOUND", `Unknown country ${iso}`);
    await db.query(`insert into pref_locations (user_id, country_id, role) values ($1,$2,$3) on conflict (user_id, country_id) do update set role=$3`, [userId, c.id, role]);
  }
  await touchProfile(db, userId);
}
