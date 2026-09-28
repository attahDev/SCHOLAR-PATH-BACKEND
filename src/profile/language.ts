import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

const MAX_OVERALL: Record<string, number> = { ielts: 9, toefl: 120, pte: 90, cambridge: 230, duolingo: 160 };

export interface LanguageTestInput { type: string; overall?: number; listening?: number; reading?: number; writing?: number; speaking?: number; testDate?: string; expiresAt?: string }

export async function addLanguageTest(db: Db, userId: string, t: LanguageTestInput): Promise<number> {
  await assertOwner(db, userId);
  if (!["ielts", "toefl", "pte", "cambridge", "duolingo", "other"].includes(t.type)) throw new ProfileError("INVALID", `Unknown test type ${t.type}`);
  const max = MAX_OVERALL[t.type];
  if (max && t.overall != null && (t.overall < 0 || t.overall > max)) throw new ProfileError("INVALID", `${t.type} overall must be between 0 and ${max}`);
  const r = await db.query(
    `insert into language_tests (user_id, type, overall, listening, reading, writing, speaking, test_date, expires_at) values ($1,$2,$3,$4,$5,$6,$7,$8,$9) returning id`,
    [userId, t.type, t.overall ?? null, t.listening ?? null, t.reading ?? null, t.writing ?? null, t.speaking ?? null, t.testDate ?? null, t.expiresAt ?? null]);
  await touchProfile(db, userId);
  return r.rows[0].id;
}

export async function setEnglishMedium(db: Db, userId: string, educationId: number, claimed: boolean, evidenceDocumentId?: number): Promise<void> {
  await assertOwner(db, userId);
  const edu = await db.query(`select 1 from education_records where id=$1 and user_id=$2`, [educationId, userId]);
  if (!edu.rows.length) throw new ProfileError("NOT_FOUND", "Education record not found for this user");
  await db.query(
    `insert into english_medium_claims (education_id, claimed, evidence_document_id) values ($1,$2,$3)
     on conflict (education_id) do update set claimed = $2, evidence_document_id = coalesce($3, english_medium_claims.evidence_document_id)`,
    [educationId, claimed, evidenceDocumentId ?? null]);
  await touchProfile(db, userId);
}

/** A test past its expiry date is treated as not current. IELTS/TOEFL are typically valid two years. */
export async function currentTests(db: Db, userId: string, now = new Date()) {
  return (await db.query(
    `select * from language_tests where user_id = $1 and (expires_at is null or expires_at >= $2) order by test_date desc nulls last`,
    [userId, now.toISOString().slice(0, 10)])).rows;
}
