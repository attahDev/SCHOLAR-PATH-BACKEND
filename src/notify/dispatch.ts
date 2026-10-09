import type { Db } from "../db.js";
import { enabledChannels } from "./preferences.js";
import type { Sender } from "./sender.js";

export const DAILY_CAP = 5;   // per user, per channel, per day -- "rate-limited per user per day" (decision-logic-v2 §5)

export interface Draft { userId: string; type: "new_match" | "deadline" | "digest" | "readiness"; entityType: string | null; entityId: string | null; dayBucket: string; subject: string; body: string; payload?: object }

/**
 * Queues a notification for every channel the user has enabled for this type. The unique constraint
 * on (user, channel, type, entity, day_bucket) makes this idempotent: calling it twice for the same
 * deadline threshold, the same opportunity's first alert, or the same week's digest is a no-op.
 */
/** Entity columns are never actually NULL when written: Postgres treats NULL as distinct from NULL in a
 *  unique index, which would silently defeat the idempotency this table exists for. Empty string stands
 *  in for "no single entity" (e.g. a digest) so ON CONFLICT can actually detect a repeat. */
const NO_ENTITY = "";

export async function queue(db: Db, d: Draft): Promise<number[]> {
  const channels = await enabledChannels(db, d.userId, d.type);
  const ids: number[] = [];
  for (const channel of channels) {
    const r = await db.query(
      `insert into notifications (user_id, channel, type, entity_type, entity_id, day_bucket, payload)
       values ($1,$2,$3,$4,$5,$6,$7) on conflict (user_id, channel, type, entity_type, entity_id, day_bucket) do nothing returning id`,
      [d.userId, channel, d.type, d.entityType ?? NO_ENTITY, d.entityId ?? NO_ENTITY, d.dayBucket, JSON.stringify({ subject: d.subject, body: d.body, ...(d.payload ?? {}) })]);
    if (r.rows[0]) ids.push(r.rows[0].id);
  }
  return ids;
}

/** Sends every queued notification for one user via the given sender, respecting the daily cap per channel. */
export async function sendQueued(db: Db, userId: string, sender: Sender, now = new Date()): Promise<{ sent: number; skipped: number }> {
  const email = (await db.query(`select email from users where id=$1`, [userId])).rows[0]?.email;
  const queued = (await db.query(`select * from notifications where user_id=$1 and status='queued' order by created_at`, [userId])).rows;
  const dayStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate())).toISOString();
  let sent = 0, skipped = 0;
  const sentTodayByChannel: Record<string, number> = {};
  for (const ch of ["email", "whatsapp", "in_app"]) {
    sentTodayByChannel[ch] = (await db.query(`select count(*)::int c from notifications where user_id=$1 and channel=$2 and status='sent' and sent_at >= $3`, [userId, ch, dayStart])).rows[0].c;
  }
  for (const n of queued) {
    if (sentTodayByChannel[n.channel] >= DAILY_CAP) {
      await db.query(`update notifications set status='skipped', skip_reason='daily cap reached' where id=$1`, [n.id]);
      skipped++; continue;
    }
    try { await sender.send(email ?? userId, n.channel, n.payload.subject, n.payload.body); }
    catch (e: any) {   // one bad delivery must not abort the rest of the batch or be recorded as sent
      await db.query(`update notifications set status='failed', skip_reason=$2 where id=$1`, [n.id, `send failed: ${String(e?.message ?? e).slice(0, 200)}`]);
      skipped++; continue;
    }
    await db.query(`update notifications set status='sent', sent_at=$2 where id=$1`, [n.id, now]);
    sentTodayByChannel[n.channel]++; sent++;
  }
  return { sent, skipped };
}

export async function markRead(db: Db, userId: string, notificationId: number): Promise<void> {
  await db.query(`update notifications set read_at=now() where id=$1 and user_id=$2 and read_at is null`, [notificationId, userId]);
}
