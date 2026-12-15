import type { Db } from "./db.js";

export const NAMES = ["signup", "profile_step_completed", "profile_complete", "first_decision_viewed", "first_useful_opportunity",
  "saved", "application_started", "application_submitted", "outcome_reported", "report_submitted",
  "paywall_shown", "upgrade_started", "upgrade_completed", "feedback_sent"] as const;

export async function track(db: Db, userId: string, name: string, props: Record<string, unknown> = {}, once = false): Promise<void> {
  if (!userId) return;
  try {
    if (once) {
      await db.query(`insert into events (user_id, name, props) select $1,$2,$3 where not exists (select 1 from events where user_id=$1 and name=$2)`, [userId, name, JSON.stringify(props)]);
    } else {
      await db.query(`insert into events (user_id, name, props) values ($1,$2,$3)`, [userId, name, JSON.stringify(props)]);
    }
  } catch (e: any) {
    console.error("track failed:", name, e?.message);
  }
}

export async function metrics(db: Db, days = 30, now = new Date()) {
  const since = new Date(now.getTime() - days * 864e5);
  const rows = (await db.query(`select name, count(*)::int events, count(distinct user_id)::int users from events where at >= $1 group by name`, [since])).rows;
  const funnel: Record<string, { events: number; users: number }> = {};
  for (const n of NAMES) funnel[n] = { events: 0, users: 0 };
  for (const r of rows) funnel[r.name] = { events: r.events, users: r.users };
  const t = (await db.query(
    `select count(*)::int n, percentile_cont(0.5) within group (order by extract(epoch from (f.at - s.at)) / 3600) as med
       from events s join events f on f.user_id = s.user_id and f.name = 'first_useful_opportunity'
      where s.name = 'signup' and s.at >= $1`, [since])).rows[0];
  return { days, funnel, signupToFirstUseful: { users: t.n, medianHours: t.med == null ? null : Math.round(Number(t.med) * 10) / 10 } };
}
