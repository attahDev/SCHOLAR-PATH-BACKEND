import type { Db } from "./db.js";

export type SubStatus = "active" | "trialing" | "past_due" | "cancelled" | "expired" | "paused" | "payment_failed";
export interface Sub { plan_code: string; status: SubStatus; current_period_end: Date | null; cancel_at_period_end: boolean }

export const GRACE_DAYS = 7;
export const FREE = "free";
export const BETA_PLAN = "premium_monthly";

/** Pure rule: which plan applies for a subscription at a moment in time. */
export function planForSubscription(sub: Sub | null, now: Date): string {
  if (!sub) return FREE;
  const end = sub.current_period_end;
  const inPeriod = end ? end.getTime() > now.getTime() : false;
  switch (sub.status) {
    case "active":
    case "trialing":
      return sub.plan_code;
    case "cancelled":
      return inPeriod ? sub.plan_code : FREE;          // paid time is honoured
    case "past_due":
    case "payment_failed": {
      if (!end) return FREE;
      const graceEnd = end.getTime() + GRACE_DAYS * 864e5;
      return now.getTime() < graceEnd ? sub.plan_code : FREE; // short grace, then Free
    }
    case "paused":
    case "expired":
    default:
      return FREE;
  }
}

async function betaOn(db: Db): Promise<boolean> {
  const r = await db.query(`select value from app_flags where key = 'beta_premium_free'`);
  return r.rows[0]?.value === true;
}

export async function currentPlanCode(db: Db, userId: string, now = new Date()): Promise<string> {
  if (await betaOn(db)) return BETA_PLAN;
  const r = await db.query(
    `select p.code as plan_code, s.status, s.current_period_end, s.cancel_at_period_end
       from subscriptions s join plans p on p.id = s.plan_id
      where s.user_id = $1 and p.active
      order by s.created_at desc limit 1`, [userId]);
  const row = r.rows[0];
  const sub: Sub | null = row ? { ...row, current_period_end: row.current_period_end ? new Date(row.current_period_end) : null } : null;
  return planForSubscription(sub, now);
}

/** The single gate the app uses. No plan names anywhere else in the code. */
export async function can(db: Db, userId: string, feature: string, now = new Date()): Promise<boolean> {
  const plan = await currentPlanCode(db, userId, now);
  const r = await db.query(
    `select 1 from plan_features pf join plans p on p.id = pf.plan_id where p.code = $1 and pf.feature_key = $2`, [plan, feature]);
  return r.rows.length > 0;
}

export type Period = "day" | "week" | "month" | "lifetime";
export function periodStart(period: Period, now: Date): string {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  if (period === "lifetime") return "1970-01-01";
  if (period === "month") d.setUTCDate(1);
  if (period === "week") d.setUTCDate(d.getUTCDate() - ((d.getUTCDay() + 6) % 7)); // Monday
  return d.toISOString().slice(0, 10);
}

export interface Usage { limit: number | null; used: number; remaining: number | null; period: Period | null; periodStart: string | null }

export async function usage(db: Db, userId: string, limitKey: string, now = new Date()): Promise<Usage> {
  const plan = await currentPlanCode(db, userId, now);
  const l = await db.query(
    `select pl.amount, pl.period from plan_limits pl join plans p on p.id = pl.plan_id where p.code = $1 and pl.limit_key = $2`, [plan, limitKey]);
  if (!l.rows[0]) return { limit: null, used: 0, remaining: null, period: null, periodStart: null }; // unlimited
  const { amount, period } = l.rows[0] as { amount: number; period: Period };
  const ps = periodStart(period, now);
  const u = await db.query(`select used from usage_counters where user_id = $1 and limit_key = $2 and period_start = $3`, [userId, limitKey, ps]);
  const used = u.rows[0]?.used ?? 0;
  return { limit: amount, used, remaining: Math.max(0, amount - used), period, periodStart: ps };
}

/** Atomically spend usage. Returns false (and spends nothing) if it would exceed the limit. */
export async function consume(db: Db, userId: string, limitKey: string, amount = 1, now = new Date()): Promise<boolean> {
  const u = await usage(db, userId, limitKey, now);
  if (u.limit === null) return true;
  if (amount > u.limit) return false;
  const r = await db.query(
    `insert into usage_counters (user_id, limit_key, period_start, used) values ($1,$2,$3,$4)
     on conflict (user_id, limit_key, period_start)
     do update set used = usage_counters.used + $4 where usage_counters.used + $4 <= $5
     returning used`, [userId, limitKey, u.periodStart, amount, u.limit]);
  return r.rows.length > 0;
}
