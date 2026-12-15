import type { Db } from "../db.js";
import { queue } from "./dispatch.js";

export const DEADLINE_THRESHOLDS = [30, 14, 7, 3, 2, 1] as const;

export async function newMatchAlerts(db: Db, userId: string, now = new Date()): Promise<number> {
  const rows = (await db.query(
    `select dr.opportunity_id, o.title, dr.eligibility
       from decision_results dr join opportunities o on o.id = dr.opportunity_id
      where dr.user_id = $1 and dr.excluded_reason is null and dr.eligibility in ('Eligible','Potentially Eligible')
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

export async function deadlineReminders(db: Db, now = new Date()): Promise<number> {
  const rows = (await db.query(
    `select distinct o.id as opportunity_id, o.title, d.closes_on::text as closes_on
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
     where dr.user_id = $1 and dr.excluded_reason is null and dr.computed_at >= $2`, [userId, weekStart.toISOString()])).rows[0];

  if (Number(counts.matches) === 0) return 0;
  const ids = await queue(db, {
    userId, type: "digest", entityType: null, entityId: null, dayBucket: isoWeek,
    subject: "Your weekly opportunity report",
    body: `${counts.matches} new matches this week — ${counts.programs} programs, ${counts.scholarships} scholarships, ${counts.deadlines_soon} with deadlines in the next two weeks.`,
    payload: counts,
  });
  return ids.length;
}

export async function searchAlerts(db: Db, userId: string): Promise<number> {
  const searches = (await db.query(`select id, name, filters, created_at from saved_searches where user_id=$1 and alerts`, [userId])).rows;
  let queued = 0;
  for (const s of searches) {
    const f = s.filters ?? {};
    const rows = (await db.query(
      `select o.id, o.title, dr.eligibility
         from opportunities o
         join countries c on c.id = o.country_id
         join decision_results dr on dr.opportunity_id = o.id and dr.user_id = $1
        where o.status = 'active' and o.created_at > $2 and dr.eligibility <> 'Not Eligible' and dr.excluded_reason is null
          and ($3::text is null or o.title ilike '%' || $3 || '%')
          and ($4::text is null or c.iso2 = $4) and ($5::text is null or o.type = $5) and ($6::text is null or o.degree_level = $6)
          and not exists (select 1 from notifications n where n.user_id = $1 and n.type = 'new_match' and n.entity_type = 'opportunity' and n.entity_id = o.id::text)`,
      [userId, s.created_at, f.q ?? null, f.country ?? null, f.type ?? null, f.level ?? null])).rows;
    for (const r of rows) {
      const ids = await queue(db, {
        userId, type: "new_match", entityType: "search", entityId: `${s.id}:${r.id}`, dayBucket: "once",
        subject: `New in your search "${s.name}"`,
        body: `${r.title} just appeared and matches your saved search "${s.name}" (${r.eligibility}). Open ScholarPath to see why.`,
      });
      if (ids.length) queued++;
    }
  }
  return queued;
}
