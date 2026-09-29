import type { Db } from "../db.js";
import { queue } from "./dispatch.js";

export const DEADLINE_THRESHOLDS = [30, 14, 7, 3, 2, 1] as const;

/**
 * New-match alerts: opportunities the student now has an Eligible/Potentially Eligible decision for,
 * with at least Medium academic fit, that haven't been alerted on before (decision-logic-v2 §5).
 * day_bucket='once' plus the unique constraint means each opportunity alerts a student exactly once,
 * however many times this runs.
 */
export async function newMatchAlerts(db: Db, userId: string, now = new Date()): Promise<number> {
  const rows = (await db.query(
    `select dr.opportunity_id, o.title, dr.eligibility
       from decision_results dr join opportunities o on o.id = dr.opportunity_id
      where dr.user_id = $1 and dr.eligibility in ('Eligible','Potentially Eligible')
        and (dr.fit->'Academic'->>'band') in ('High','Medium')`, [userId])).rows;
  let queued = 0;
  for (const r of rows) {
    const ids = await queue(db, {
      userId, type: "new_match", entityType: "opportunity", entityId: String(r.opportunity_id), dayBucket: "once",
      subject: "A new opportunity matches your profile",
      body: `${r.title} — ${r.eligibility}. Open Pathfinder to see why it matches and what's missing.`,
    });
    if (ids.length) queued++;
  }
  return queued;
}

/**
 * Deadline reminders for saved opportunities and tracked applications, at the standard thresholds.
 * day_bucket is the threshold itself, so a student gets at most one reminder per threshold per item,
 * even if this job runs more than once on the same day.
 */
export async function deadlineReminders(db: Db, now = new Date()): Promise<number> {
  const rows = (await db.query(
    `select distinct o.id as opportunity_id, o.title, d.closes_on
       from opportunities o join deadlines d on d.opportunity_id = o.id
      where d.closes_on is not null and not d.rolling
        and o.id in (select opportunity_id from saved_opportunities union select opportunity_id from applications)`)).rows;
  const users = (await db.query(
    `select distinct user_id, opportunity_id from (
        select user_id, opportunity_id from saved_opportunities
        union select user_id, opportunity_id from applications) x`)).rows;

  let queued = 0;
  for (const r of rows) {
    const days = Math.ceil((new Date(r.closes_on).getTime() - now.getTime()) / 864e5);
    const threshold = DEADLINE_THRESHOLDS.find(t => days === t);
    if (threshold == null) continue;
    for (const u of users.filter((x: any) => x.opportunity_id === r.opportunity_id)) {
      const ids = await queue(db, {
        userId: u.user_id, type: "deadline", entityType: "opportunity", entityId: String(r.opportunity_id), dayBucket: String(threshold),
        subject: `Deadline in ${threshold} day${threshold === 1 ? "" : "s"}: ${r.title}`,
        body: `The deadline for ${r.title} is ${r.closes_on} (${threshold} day${threshold === 1 ? "" : "s"} left).`,
      });
      if (ids.length) queued++;
    }
  }
  return queued;
}

/** Weekly digest, once per ISO week per user (decision-logic-v2 §5, §6). */
export async function weeklyDigest(db: Db, userId: string, now = new Date()): Promise<number> {
  const weekStart = new Date(now); weekStart.setUTCDate(weekStart.getUTCDate() - ((weekStart.getUTCDay() + 6) % 7)); weekStart.setUTCHours(0, 0, 0, 0);
  const isoWeek = weekStart.toISOString().slice(0, 10);

  const counts = (await db.query(
    `select
       count(*) filter (where dr.eligibility in ('Eligible','Potentially Eligible')) as matches,
       count(*) filter (where o.type = 'program' and dr.eligibility in ('Eligible','Potentially Eligible')) as programs,
       count(*) filter (where o.type = 'scholarship' and dr.eligibility in ('Eligible','Potentially Eligible')) as scholarships,
       count(*) filter (where dr.eligibility in ('Eligible','Potentially Eligible') and exists (
         select 1 from deadlines d where d.opportunity_id = o.id and d.closes_on is not null and not d.rolling and d.closes_on <= (current_date + interval '14 days'))) as deadlines_soon
     from decision_results dr join opportunities o on o.id = dr.opportunity_id
     where dr.user_id = $1 and dr.computed_at >= $2`, [userId, weekStart.toISOString()])).rows[0];

  if (Number(counts.matches) === 0) return 0;   // nothing to report is not worth a notification
  const ids = await queue(db, {
    userId, type: "digest", entityType: null, entityId: null, dayBucket: isoWeek,
    subject: "Your weekly opportunity report",
    body: `${counts.matches} new matches this week — ${counts.programs} programs, ${counts.scholarships} scholarships, ${counts.deadlines_soon} with deadlines in the next two weeks.`,
    payload: counts,
  });
  return ids.length;
}
