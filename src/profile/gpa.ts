import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

export interface CourseInput { name: string; code?: string; credits: number; grade: string; gradePoint: number; subjectSlug?: string; semester?: string; session?: string }

/** Credit-weighted GPA over a set of courses. Supports one or many semesters at once. */
export function calculateGpa(courses: CourseInput[]): { gpa: number; totalCredits: number } {
  const totalCredits = courses.reduce((s, c) => s + c.credits, 0);
  if (totalCredits === 0) throw new ProfileError("NO_CREDITS", "At least one course with credits is required");
  const points = courses.reduce((s, c) => s + c.credits * c.gradePoint, 0);
  return { gpa: Math.round((points / totalCredits) * 1000) / 1000, totalCredits };
}

export async function saveCourses(db: Db, userId: string, educationId: number, courses: CourseInput[]): Promise<{ gpaRecordId: number; gpa: number }> {
  await assertOwner(db, userId);
  const edu = await db.query(`select 1 from education_records where id=$1 and user_id=$2`, [educationId, userId]);
  if (!edu.rows.length) throw new ProfileError("NOT_FOUND", "Education record not found for this user");
  for (const c of courses) {
    const subj = c.subjectSlug ? (await db.query(`select id from subject_taxonomy where slug=$1`, [c.subjectSlug])).rows[0]?.id ?? null : null;
    await db.query(`insert into courses (education_id, name, code, credits, grade, grade_point, subject_id, semester, session) values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
      [educationId, c.name, c.code ?? null, c.credits, c.grade, c.gradePoint, subj, c.semester ?? null, c.session ?? null]);
  }
  const { gpa } = calculateGpa(courses);
  return { gpaRecordId: await recordGpa(db, userId, educationId, gpa, 5, "calculated"), gpa };
}

/**
 * Records a new GPA value. Never overwrites a prior record: the old row is marked
 * superseded_by and stays queryable, so history is preserved (v1/v2 spec rule 2).
 */
export async function recordGpa(db: Db, userId: string, educationId: number, value: number, scale: number, source: "entered" | "calculated", classification?: string): Promise<number> {
  await assertOwner(db, userId);
  const edu = await db.query(`select 1 from education_records where id=$1 and user_id=$2`, [educationId, userId]);
  if (!edu.rows.length) throw new ProfileError("NOT_FOUND", "Education record not found for this user");
  if (value > scale) throw new ProfileError("INVALID", "GPA value cannot exceed its own scale");
  const prev = await db.query(`select id from gpa_records where education_id=$1 and superseded_by is null order by created_at desc limit 1`, [educationId]);
  const r = await db.query(`insert into gpa_records (education_id, value, scale, classification, source) values ($1,$2,$3,$4,$5) returning id`,
    [educationId, value, scale, classification ?? null, source]);
  if (prev.rows[0]) await db.query(`update gpa_records set superseded_by = $2 where id = $1`, [prev.rows[0].id, r.rows[0].id]);
  await touchProfile(db, userId);
  return r.rows[0].id;
}

export async function gpaHistory(db: Db, educationId: number) {
  return (await db.query(`select id, value, scale, classification, source, superseded_by, created_at from gpa_records where education_id=$1 order by created_at`, [educationId])).rows;
}

/**
 * Converts a GPA to a target grading system. University-specific rules take precedence
 * over the generic proportional conversion, per the spec's "never claim official equivalency" rule.
 */
export async function convertGpa(db: Db, gpaRecordId: number, targetSystemId: number): Promise<{ value: number; method: "official" | "institution" | "indicative"; ruleId: number | null; label: string }> {
  const g = (await db.query(`select value, scale from gpa_records where id=$1`, [gpaRecordId])).rows[0];
  if (!g) throw new ProfileError("NOT_FOUND", "GPA record not found");
  const target = (await db.query(`select scale_min, scale_max, higher_is_better from grading_systems where id=$1`, [targetSystemId])).rows[0];
  if (!target) throw new ProfileError("NOT_FOUND", "Target grading system not found");

  const rule = (await db.query(
    `select id, method, rule from conversion_rules where to_system_id = $1 and verification_status = 'verified' order by method = 'official' desc limit 1`, [targetSystemId])).rows[0];

  let value: number, method: "official" | "institution" | "indicative", ruleId: number | null = null;
  if (rule && rule.method !== "indicative") {
    // Institution/official formula rules are stored as data; only the well-known Bavarian formula is implemented here.
    if (rule.rule?.formula?.includes("Nmax")) {
      const Nmax = rule.rule.vars?.Nmax_value ?? g.scale, Nmin = rule.rule.vars?.Nmin_value ?? 1;
      value = Math.round((1 + 3 * (Nmax - g.value) / (Nmax - Nmin)) * 1000) / 1000;
    } else value = Math.round((g.value / g.scale) * (target.scale_max - target.scale_min) * 1000) / 1000;
    method = rule.method; ruleId = rule.id;
  } else {
    value = Math.round((g.value / g.scale) * (target.scale_max ?? 10) * 1000) / 1000;
    method = "indicative"; ruleId = rule?.id ?? null;
  }
  const label = method === "indicative"
    ? "Indicative conversion. The receiving institution may apply its own official equivalency."
    : `Converted using the ${method} methodology for this institution/authority.`;
  const r = await db.query(`insert into gpa_conversions (gpa_record_id, target_system_id, converted_value, method, conversion_rule_id) values ($1,$2,$3,$4,$5) returning id`,
    [gpaRecordId, targetSystemId, value, method, ruleId]);
  return { value, method, ruleId, label };
}
