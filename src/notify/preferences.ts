import type { Db } from "../db.js";

export const CHANNELS = ["email", "whatsapp", "in_app"] as const;
export const TYPES = ["new_match", "deadline", "digest", "readiness"] as const;

/**
 * Sensible defaults: email + in-app on for everything, WhatsApp off until the student opts in
 * (per the v1/v2 product docs -- WhatsApp needs its own consent and business-API setup).
 */
export async function ensureDefaultPrefs(db: Db, userId: string): Promise<void> {
  for (const type of TYPES) for (const channel of CHANNELS) {
    const enabled = channel !== "whatsapp";
    await db.query(`insert into notification_prefs (user_id, channel, type, enabled) values ($1,$2,$3,$4) on conflict (user_id, channel, type) do nothing`, [userId, channel, type, enabled]);
  }
}

export async function setPreference(db: Db, userId: string, channel: string, type: string, enabled: boolean): Promise<void> {
  await db.query(
    `insert into notification_prefs (user_id, channel, type, enabled) values ($1,$2,$3,$4)
     on conflict (user_id, channel, type) do update set enabled = $4`, [userId, channel, type, enabled]);
}

export async function enabledChannels(db: Db, userId: string, type: string): Promise<string[]> {
  await ensureDefaultPrefs(db, userId);
  return (await db.query(`select channel from notification_prefs where user_id=$1 and type=$2 and enabled`, [userId, type])).rows.map((r: any) => r.channel);
}
