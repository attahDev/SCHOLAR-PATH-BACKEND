import type { Db } from "../db.js";
import { enqueue } from "../jobs.js";

export class ProfileError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}

export async function assertOwner(db: Db, userId: string): Promise<void> {
  const r = await db.query(`select 1 from users where id = $1 and deleted_at is null`, [userId]);
  if (!r.rows.length) throw new ProfileError("NOT_FOUND", "User not found");
}

/**
 * Any change that affects matching bumps profile_version and queues a recompute.
 * decision_results store the version they were computed against, so stale results are easy to find.
 */
export async function touchProfile(db: Db, userId: string): Promise<void> {
  await db.query(
    `insert into user_profiles (user_id, profile_version) values ($1, 1)
     on conflict (user_id) do update set profile_version = user_profiles.profile_version + 1, updated_at = now()`, [userId]);
  await enqueue(db, "decision", "recompute_user", { userId });
}
