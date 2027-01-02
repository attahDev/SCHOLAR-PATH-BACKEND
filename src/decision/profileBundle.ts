import type { Db } from "../db.js";

export const LEVELS = ["secondary", "bachelor", "master", "phd"];

export interface ProfileBundle {
  profileVersion: number;
  citizenshipIso2: string | null;
  degreeFieldIds: number[];
  gpa: { value: number; scale: number; classification: string | null; educationFieldId: number | null; countryIso2: string | null } | null;
  coveredSubjectIds: Set<number>;
  languageTests: Array<{ type: string; overall: number | null }>;
  englishMedium: boolean;
  prefFields: { primary: number[]; related: number[]; excluded: number[] };
  prefCountries: { preferred: number[]; acceptable: number[]; excluded: number[] };
  anywhere: boolean;
  fundingPref: string;
  maxAnnualTotalEur: number | null;
  availableFundsEur: number | null;
  targetDegreeLevel: string | null;
  heldLevel: string | null;
  enrolledLevel: string | null;
  hasResearchProposal: boolean;
  workYears: number | null; studyMode: string | null; deliveryPref: string | null; careerInterests: string | null;
  monthlyBudget: number | null; startBy: string | null; englishTestOn: string | null;
}

export async function loadProfileBundle(db: Db, userId: string): Promise<ProfileBundle> {
  const up = (await db.query(`select profile_version, citizenship_country_id from user_profiles where user_id=$1`, [userId])).rows[0];
  const citizenship = up?.citizenship_country_id
    ? (await db.query(`select iso2 from countries where id=$1`, [up.citizenship_country_id])).rows[0]?.iso2 ?? null : null;

  const edu = (await db.query(`select id, field_id, degree_level, status from education_records where user_id=$1`, [userId])).rows;
  const top = (rows: any[]) => LEVELS.filter(l => rows.some((e: any) => e.degree_level === l)).pop() ?? null;
  const heldLevel = top(edu.filter((e: any) => e.status === "completed"));
  const enrolledLevel = top(edu.filter((e: any) => e.status === "enrolled"));
  const degreeFieldIds = [...new Set(edu.map((e: any) => e.field_id).filter((x: any) => x != null))];

  const gpaRow = (await db.query(
    `select g.value, g.scale, g.classification, er.field_id, c.iso2
       from gpa_records g join education_records er on er.id = g.education_id left join countries c on c.id = er.institution_country_id
      where er.user_id = $1 and g.superseded_by is null
      order by g.created_at desc limit 1`, [userId])).rows[0];
  const gpa = gpaRow ? { value: Number(gpaRow.value), scale: Number(gpaRow.scale), classification: gpaRow.classification, educationFieldId: gpaRow.field_id, countryIso2: gpaRow.iso2 ?? null } : null;

  const subj = (await db.query(
    `select distinct c.subject_id from courses c join education_records er on er.id = c.education_id
      where er.user_id = $1 and c.subject_id is not null`, [userId])).rows;
  const coveredSubjectIds = new Set(subj.map((s: any) => s.subject_id));

  const langRows = (await db.query(
    `select type, overall from language_tests where user_id=$1 and (expires_at is null or expires_at >= current_date)`, [userId])).rows;
  const englishMedium = (await db.query(
    `select 1 from english_medium_claims emc join education_records er on er.id = emc.education_id
      where er.user_id = $1 and emc.claimed`, [userId])).rows.length > 0;

  const pf = (await db.query(`select field_id, role from pref_fields where user_id=$1`, [userId])).rows;
  const prefFields = {
    primary: pf.filter((r: any) => r.role === "primary").map((r: any) => r.field_id),
    related: pf.filter((r: any) => r.role === "related").map((r: any) => r.field_id),
    excluded: pf.filter((r: any) => r.role === "excluded").map((r: any) => r.field_id),
  };
  const pl = (await db.query(`select country_id, role from pref_locations where user_id=$1`, [userId])).rows;
  const prefCountries = {
    preferred: pl.filter((r: any) => r.role === "preferred").map((r: any) => r.country_id),
    acceptable: pl.filter((r: any) => r.role === "acceptable").map((r: any) => r.country_id),
    excluded: pl.filter((r: any) => r.role === "excluded").map((r: any) => r.country_id),
  };
  const prefs = (await db.query(`select *, start_by::text as start_text, english_test_on::text as test_text from preferences where user_id=$1`, [userId])).rows[0];
  const research = (await db.query(`select has_proposal from research_profile where user_id=$1`, [userId])).rows[0];

  return {
    profileVersion: up?.profile_version ?? 1, citizenshipIso2: citizenship, degreeFieldIds, gpa, coveredSubjectIds,
    languageTests: langRows.map((r: any) => ({ type: r.type, overall: r.overall != null ? Number(r.overall) : null })),
    englishMedium, prefFields, prefCountries, anywhere: prefs?.anywhere ?? false, fundingPref: prefs?.funding_pref ?? "no_preference",
    maxAnnualTotalEur: prefs?.max_annual_total_eur != null ? Number(prefs.max_annual_total_eur) : null,
    availableFundsEur: prefs?.available_funds_eur != null ? Number(prefs.available_funds_eur) : null,
    targetDegreeLevel: prefs?.target_degree_level ?? null, heldLevel, enrolledLevel, hasResearchProposal: research?.has_proposal ?? false,
    workYears: prefs?.work_years != null ? Number(prefs.work_years) : null, studyMode: prefs?.study_mode ?? null, deliveryPref: prefs?.delivery_pref ?? null,
    careerInterests: prefs?.career_interests ?? null, monthlyBudget: prefs?.monthly_living_budget_eur != null ? Number(prefs.monthly_living_budget_eur) : null,
    startBy: prefs?.start_text ?? null, englishTestOn: prefs?.test_text ?? null,
  };
}
