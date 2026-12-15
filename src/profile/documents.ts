import type { Db } from "../db.js";
import { assertOwner, touchProfile, ProfileError } from "./common.js";

export const DOCUMENT_TYPES = ["passport", "degree_certificate", "transcript", "cv", "english_certificate",
  "recommendation_letter", "sop", "motivation_letter", "research_proposal", "portfolio", "other"] as const;

export async function ensureDocumentRows(db: Db, userId: string): Promise<void> {
  await assertOwner(db, userId);
  for (const t of DOCUMENT_TYPES)
    await db.query(`insert into documents (user_id, type, status) values ($1,$2,'missing') on conflict (user_id, type) do nothing`, [userId, t]);
}

export async function uploadDocument(db: Db, userId: string, type: string, storageRef: string, expiresAt?: string): Promise<void> {
  await assertOwner(db, userId);
  if (!DOCUMENT_TYPES.includes(type as any)) throw new ProfileError("INVALID", `Unknown document type ${type}`);
  await db.query(
    `insert into documents (user_id, type, storage_ref, status, uploaded_at, expires_at) values ($1,$2,$3,'uploaded',now(),$4)
     on conflict (user_id, type) do update set storage_ref=$3, status='uploaded', uploaded_at=now(), expires_at=$4`,
    [userId, type, storageRef, expiresAt ?? null]);
  await touchProfile(db, userId);
}

export async function expireDocuments(db: Db, now: Date): Promise<number> {
  const r = await db.query(`update documents set status='expired' where status='uploaded' and expires_at is not null and expires_at < $1 returning id`, [now.toISOString()]);
  return r.rows.length;
}

export async function documentStatus(db: Db, userId: string) {
  await ensureDocumentRows(db, userId);
  return (await db.query(`select type, status, uploaded_at, expires_at from documents where user_id=$1 order by type`, [userId])).rows;
}
