import type { Db } from "../db.js";
import { loadProfileBundle } from "./profileBundle.js";
import { loadOpportunityBundle, type OpportunityBundle } from "./opportunityBundle.js";
import { evaluateRequirement, gateByVerification, type Outcome } from "./requirements.js";
import { computeFit, computeNetCost, type Fit } from "./fit.js";
import { activeConfig } from "./config.js";

export type Eligibility = "Eligible" | "Potentially Eligible" | "Not Eligible" | "Unknown";
export interface EvidenceItem { polarity: "positive" | "warning" | "negative"; text: string; userValue?: string; reqValue?: string; unconfirmed?: boolean }
export interface DecisionResult {
  userId: string; opportunityId: number; profileVersion: number; configVersion: number;
  eligibility: Eligibility; eligibilityDetail: Array<{ kind: string; strictness: string; outcome: Outcome; text: string; userValue: string; reqValue: string; unconfirmed: boolean }>;
  fit: Fit; evidence: EvidenceItem[]; netCostEur: number | null; rankKey: number;
}

const TIER: Record<Eligibility, number> = { Eligible: 3, "Potentially Eligible": 2, Unknown: 1, "Not Eligible": 0 };

/**
 * Recomputes one user/opportunity pair from scratch. Pure aside from its reads —
 * given the same profile_version and opportunity state it always returns the same result.
 */
export async function computeDecision(db: Db, userId: string, opportunityId: number, now = new Date()): Promise<DecisionResult> {
  const cfg = await activeConfig(db);
  const p = await loadProfileBundle(db, userId);
  const o = await loadOpportunityBundle(db, opportunityId, now);

  const evaluated = await Promise.all(o.requirements.map(r => evaluateRequirement(db, r, p, cfg.thresholds.indicative_gpa_margin)));
  const detail = evaluated.map(e => {
    const { outcome, unconfirmed } = gateByVerification(e.raw, e.req.status);
    return { kind: e.req.kind, strictness: e.req.strictness, outcome, text: e.text, userValue: e.userValue, reqValue: e.reqValue, unconfirmed };
  });

  const hard = detail.filter(d => d.strictness === "hard");
  let eligibility: Eligibility;
  if (hard.some(d => d.outcome === "unmet")) eligibility = "Not Eligible";
  else if (hard.length > 0 && hard.every(d => d.outcome === "met" && !d.unconfirmed)) eligibility = "Eligible";
  else if (hard.some(d => d.outcome === "met")) eligibility = "Potentially Eligible";
  else eligibility = "Unknown";

  const fit = await computeFit(db, p, o, cfg);
  const { net } = computeNetCost(o);

  const evidence: EvidenceItem[] = [];
  if (eligibility === "Not Eligible") {
    for (const d of detail.filter(x => x.outcome === "unmet"))
      evidence.push({ polarity: "negative", text: d.text, userValue: d.userValue, reqValue: d.reqValue });
  } else {
    const relBand = fit.Academic.band;
    evidence.push({ polarity: relBand === "Low" ? "warning" : "positive", text: relBand === "High" ? "Strongly relevant to your chosen fields" : "Related to your chosen fields", unconfirmed: false });
    const geoOk = fit.Geographic.score != null && fit.Geographic.score >= 70;
    evidence.push({ polarity: geoOk ? "positive" : "warning", text: geoOk ? "Country matches your preferences" : "Not one of your preferred countries" });
    if (net != null) evidence.push({ polarity: p.maxAnnualTotalEur == null || net <= p.maxAnnualTotalEur ? "positive" : "negative", text: `Estimated annual cost after verified funding: €${net.toLocaleString()}` });
    for (const d of detail.filter(x => x.strictness !== "hard" || x.unconfirmed))
      evidence.push({ polarity: d.outcome === "unmet" ? "negative" : d.unconfirmed || d.outcome === "unknown" ? "warning" : "positive", text: d.text, unconfirmed: d.unconfirmed });
  }

  const vals = [fit.Academic, fit.Financial, fit.Funding, fit.Language, fit.Geographic].map(d => d.score).filter((x): x is number => x != null);
  const avg = vals.length ? vals.reduce((s, x) => s + x, 0) / vals.length : 0;
  const urgency = o.deadlineDays != null && o.deadlineDays <= cfg.thresholds.deadline_urgency_days ? 4 : 0;
  const rankKey = TIER[eligibility] * 1000 + avg + urgency;

  return { userId, opportunityId, profileVersion: p.profileVersion, configVersion: cfg.version, eligibility, eligibilityDetail: detail, fit, evidence, netCostEur: net, rankKey };
}

export async function saveDecision(db: Db, d: DecisionResult): Promise<void> {
  await db.query(
    `insert into decision_results (user_id, opportunity_id, profile_version, config_version, eligibility, eligibility_detail, fit, evidence, net_cost_eur, rank_key, computed_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,now())
     on conflict (user_id, opportunity_id) do update set
       profile_version=$3, config_version=$4, eligibility=$5, eligibility_detail=$6, fit=$7, evidence=$8, net_cost_eur=$9, rank_key=$10, computed_at=now()`,
    [d.userId, d.opportunityId, d.profileVersion, d.configVersion, d.eligibility, JSON.stringify(d.eligibilityDetail), JSON.stringify(d.fit), JSON.stringify(d.evidence), d.netCostEur, d.rankKey]);
}

/** Recomputes every active opportunity for one user. This is what the `decision` queue worker calls. */
export async function recomputeUser(db: Db, userId: string, now = new Date()): Promise<number> {
  const opps = (await db.query(`select id from opportunities where status='active'`)).rows;
  for (const o of opps) await saveDecision(db, await computeDecision(db, userId, o.id, now));
  return opps.length;
}

export async function dashboardFor(db: Db, userId: string, limit = 20) {
  return (await db.query(
    `select dr.*, o.title, o.type, o.country_id from decision_results dr join opportunities o on o.id = dr.opportunity_id
      where dr.user_id = $1 order by dr.rank_key desc limit $2`, [userId, limit])).rows;
}
