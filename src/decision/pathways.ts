import type { Db } from "../db.js";
import { computeDecision, type DecisionResult } from "./engine.js";
import { bestFieldRelation } from "./fieldRelation.js";

export interface Route { opportunityId: number; title: string; group: "same_goal" | "related_program"; relation: number; decision: DecisionResult; why: string }

export async function findPathways(db: Db, userId: string, goalOpportunityId: number, now = new Date(), max = 6): Promise<Route[]> {
  const goal = (await db.query(`select field_id, country_id, degree_level from opportunities where id=$1`, [goalOpportunityId])).rows[0];
  if (!goal) return [];
  const candidates = (await db.query(
    `select id, title, field_id from opportunities where status='active' and id <> $1 and degree_level = $2`, [goalOpportunityId, goal.degree_level])).rows;

  const scored: Route[] = [];
  for (const c of candidates) {
    const relation = await bestFieldRelation(db, goal.field_id, [c.field_id]);
    if (relation < 0.6) continue;
    const decision = await computeDecision(db, userId, c.id, now);
    if (decision.excludedReason || decision.eligibility === "Not Eligible" || decision.eligibility === "Unknown") continue;
    scored.push({
      opportunityId: c.id, title: c.title, relation, decision,
      group: c.field_id === goal.field_id ? "same_goal" : "related_program",
      why: c.field_id === goal.field_id ? "Same field, a different school" : `Related field, sharing core subjects with your goal (relation ${Math.round(relation * 100)}%)`,
    });
  }
  return scored.sort((a, b) => b.decision.rankKey - a.decision.rankKey).slice(0, max);
}
