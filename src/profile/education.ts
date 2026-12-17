import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

export interface EducationInput {
  institutionName: string; institutionCountryIso2?: string; degreeLevel: string; degreeTitle?: string;
  fieldSlug?: string; specialization?: string; startYear?: number; endYear?: number; status?: "completed" | "enrolled"; studyLanguage?: string;
}
const LEVELS = ["secondary", "bachelor", "master", "phd", "other"];

export async function addEducation(db: Db, userId: string, e: EducationInput): Promise<number> {
  await assertOwner(db, userId);
  if (!LEVELS.includes(e.degreeLevel)) throw new ProfileError("INVALID", `Unknown degreeLevel ${e.degreeLevel}`);
  if (e.status !== "enrolled" && e.endYear == null) {
  }
  const country = e.institutionCountryIso2 ? (await db.query(`select id from countries where iso2=$1`, [e.institutionCountryIso2])).rows[0]?.id ?? null : null;
  const field = e.fieldSlug ? (await db.query(`select id from fields where slug=$1`, [e.fieldSlug])).rows[0]?.id ?? null : null;
  const r = await db.query(
    `insert into education_records (user_id, institution_name, institution_country_id, degree_level, degree_title, field_id, specialization, start_year, end_year, status, study_language)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) returning id`,
    [userId, e.institutionName, country, e.degreeLevel, e.degreeTitle ?? null, field, e.specialization ?? null,
     e.startYear ?? null, e.status === "enrolled" ? null : (e.endYear ?? null), e.status ?? "completed", e.studyLanguage ?? null]);
  await touchProfile(db, userId);
  return r.rows[0].id;
}

export async function listEducation(db: Db, userId: string) {
  return (await db.query(
    `select er.*, c.name as country_name, f.name as field_name,
       (select g.value from gpa_records g where g.education_id = er.id and g.superseded_by is null order by g.created_at desc limit 1) as current_gpa,
       (select g.scale from gpa_records g where g.education_id = er.id and g.superseded_by is null order by g.created_at desc limit 1) as current_scale
     from education_records er left join countries c on c.id = er.institution_country_id left join fields f on f.id = er.field_id
     where er.user_id = $1 order by er.start_year nulls last`, [userId])).rows;
}

export async function updateEducation(db: Db, userId: string, id: number, e: EducationInput): Promise<void> {
  await assertOwner(db, userId);
  if (!LEVELS.includes(e.degreeLevel)) throw new ProfileError("INVALID", `Unknown degreeLevel ${e.degreeLevel}`);
  const country = e.institutionCountryIso2 ? (await db.query(`select id from countries where iso2=$1`, [e.institutionCountryIso2])).rows[0]?.id ?? null : null;
  const field = e.fieldSlug ? (await db.query(`select id from fields where slug=$1`, [e.fieldSlug])).rows[0]?.id ?? null : null;
  await db.query(
    `update education_records set institution_name=$3, institution_country_id=$4, degree_level=$5, degree_title=$6, field_id=$7, end_year=$8 where id=$1 and user_id=$2`,
    [id, userId, e.institutionName, country, e.degreeLevel, e.degreeTitle ?? null, field, e.endYear ?? null]);
  await touchProfile(db, userId);
}
