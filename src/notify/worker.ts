import type { Db } from "../db.js";
import { newMatchAlerts, deadlineReminders, weeklyDigest } from "./triggers.js";
import { sendQueued } from "./dispatch.js";
import type { Sender } from "./sender.js";
import { enqueue } from "../jobs.js";

export async function onDecisionsUpdated(db: Db, userId: string): Promise<void> {
  await enqueue(db, "notify", "new_match_alerts", { userId });
}

export async function runNightly(db: Db, sender: Sender, now = new Date()): Promise<{ deadlineAlerts: number; digests: number; sent: number; skipped: number }> {
  const deadlineAlerts = await deadlineReminders(db, now);
  const students = (await db.query(`select id from users where role='student' and deleted_at is null`)).rows;
  let digests = 0, sent = 0, skipped = 0;
  for (const s of students) {
    digests += await weeklyDigest(db, s.id, now);
    const r = await sendQueued(db, s.id, sender, now);
    sent += r.sent; skipped += r.skipped;
  }
  return { deadlineAlerts, digests, sent, skipped };
}
