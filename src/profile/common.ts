import type { Db } from "../db.js";
import { enqueue } from "../jobs.js";

export class ProfileError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}

export async function assertOwner(db: Db, userId: string): Promise<void> {
  const r = await db.query(`select 1 from users where id = $1 and deleted_at is null`, [userId]);
  if (!r.rows.length) throw new ProfileError("NOT_FOUND", "User not found");
}

export async function touchProfile(db: Db, userId: string): Promise<void> {
  await db.query(
    `insert into user_profiles (user_id, profile_version) values ($1, 1)
     on conflict (user_id) do update set profile_version = user_profiles.profile_version + 1, updated_at = now()`, [userId]);
  const queued = await db.query(`select 1 from jobs where queue='decision' and type='recompute_user' and status='queued' and payload->>'userId'=$1 limit 1`, [userId]);
  if (!queued.rows.length) await enqueue(db, "decision", "recompute_user", { userId });
}
