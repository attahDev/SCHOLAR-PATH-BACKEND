import type { Db } from "../db.js";
import { consume } from "../entitlements.js";
import { AppsError } from "./common.js";

/**
 * Spends one unit of the 'saved_opportunities' usage limit only on a genuinely new save.
 * Free plans cap total lifetime saves; Premium has no row for this limit key, so consume() always
 * succeeds for them (see entitlements.ts: no plan_limits row = unlimited).
 */
export async function saveOpportunity(db: Db, userId: string, opportunityId: number): Promise<void> {
  const already = await db.query(`select 1 from saved_opportunities where user_id=$1 and opportunity_id=$2`, [userId, opportunityId]);
  if (already.rows.length) return;
  const ok = await consume(db, userId, "saved_opportunities", 1);
  if (!ok) throw new AppsError("LIMIT_REACHED", "You've reached the Free plan's saved-opportunities limit. Upgrade to save more.");
  await db.query(`insert into saved_opportunities (user_id, opportunity_id) values ($1,$2) on conflict do nothing`, [userId, opportunityId]);
}

export async function unsaveOpportunity(db: Db, userId: string, opportunityId: number): Promise<void> {
  await db.query(`delete from saved_opportunities where user_id=$1 and opportunity_id=$2`, [userId, opportunityId]);
}

export async function listSaved(db: Db, userId: string) {
  return (await db.query(
    `select o.id, o.title, o.type, o.country_id, s.saved_at, dr.eligibility, dr.fit, dr.net_cost_eur
       from saved_opportunities s join opportunities o on o.id = s.opportunity_id
       left join decision_results dr on dr.user_id = s.user_id and dr.opportunity_id = s.opportunity_id
      where s.user_id = $1 order by s.saved_at desc`, [userId])).rows;
}
