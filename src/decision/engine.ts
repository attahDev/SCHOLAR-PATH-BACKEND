import type { Db } from "../db.js";
import { queueUser } from "../jobs.js";
import { loadProfileBundle, type ProfileBundle } from "./profileBundle.js";
import { loadOpportunityBundle, type OpportunityBundle } from "./opportunityBundle.js";
import { evaluateRequirement, gateByVerification, type Outcome } from "./requirements.js";
import { computeFit, computeNetCost, fieldRelations, type Fit } from "./fit.js";
import { activeConfig } from "./config.js";

export type Eligibility = "Eligible" | "Potentially Eligible" | "Not Eligible" | "Unknown";
export interface EvidenceItem { polarity: "positive" | "warning" | "negative"; text: string; userValue?: string; reqValue?: string; unconfirmed?: boolean }
export interface DecisionResult {
  userId: string; opportunityId: number; profileVersion: number; configVersion: number;
  eligibility: Eligibility; eligibilityDetail: Array<{ kind: string; strictness: string; outcome: Outcome; text: string; userValue: string; reqValue: string; unconfirmed: boolean; verified: boolean }>;
  fit: Fit; evidence: EvidenceItem[]; netCostEur: number | null; netCostMinEur: number | null; costBasis: "tuition_only" | "estimated" | "full" | null; excludedReason: string | null; rankKey: number;
}

const TIER: Record<Eligibility, number> = { Eligible: 3, "Potentially Eligible": 2, Unknown: 1, "Not Eligible": 0 };
const LANG_KINDS = ["ielts_min", "toefl_min", "english_medium_accepted"];
const LEVELS = ["bachelor", "master", "phd"];

export const EXCLUSION_TEXT: Record<string, string> = {
  country: "You asked to exclude this country",
  field: "You asked to exclude this field",
  degree_level: "This is a different degree level from the one you're looking for",
  deadline_passed: "Applications for this have closed",
};

type Hard = { kind: string; outcome: Outcome; unconfirmed: boolean };

function hardOutcomes(detail: Array<Hard & { strictness: string }>): Hard[] {
  const hard = detail.filter(d => d.strictness === "hard");
  const lang = hard.filter(d => LANG_KINDS.includes(d.kind));
  if (lang.length < 2) return hard;
  const rest = hard.filter(d => !LANG_KINDS.includes(d.kind));
  const met = lang.filter(d => d.outcome === "met");
  const group: Hard = met.length
    ? { kind: "language_proof", outcome: "met", unconfirmed: !met.some(d => !d.unconfirmed) }
    : lang.every(d => d.outcome === "unmet") ? { kind: "language_proof", outcome: "unmet", unconfirmed: false }
    : { kind: "language_proof", outcome: "unknown", unconfirmed: false };
  return [...rest, group];
}

function exclusion(p: ProfileBundle, o: OpportunityBundle): string | null {
  if (p.prefCountries.excluded.includes(o.countryId)) return "country";
  if (p.prefFields.excluded.includes(o.fieldId)) return "field";
  if (p.targetDegreeLevel && LEVELS.includes(p.targetDegreeLevel) && LEVELS.includes(o.degreeLevel) && p.targetDegreeLevel !== o.degreeLevel) return "degree_level";
  if (o.closed) return "deadline_passed";
  return null;
}

type Loaded = { cfg: Awaited<ReturnType<typeof activeConfig>>; p: ProfileBundle };

export async function computeDecision(db: Db, userId: string, opportunityId: number, now = new Date(), loaded?: Loaded): Promise<DecisionResult> {
  const cfg = loaded?.cfg ?? await activeConfig(db);
  const p = loaded?.p ?? await loadProfileBundle(db, userId);
  const o = await loadOpportunityBundle(db, opportunityId, now);

  const evaluated = await Promise.all(o.requirements.map(r => evaluateRequirement(db, r, p, cfg.thresholds.indicative_gpa_margin)));
  const detail = evaluated.map(e => {
    const { outcome, unconfirmed } = gateByVerification(e.raw, e.req.status);
    return { kind: e.req.kind, strictness: e.req.strictness, outcome, text: e.text, userValue: e.userValue, reqValue: e.reqValue, unconfirmed, verified: e.req.status === "verified" };
  });

  const hard = hardOutcomes(detail);
  let eligibility: Eligibility;
  if (hard.some(d => d.outcome === "unmet")) eligibility = "Not Eligible";
  else if (hard.length > 0 && hard.every(d => d.outcome === "met" && !d.unconfirmed)) eligibility = "Eligible";
  else if (hard.some(d => d.outcome === "met")) eligibility = "Potentially Eligible";
  else eligibility = "Unknown";

  const fit = await computeFit(db, p, o, cfg);
  const { net, netMin } = computeNetCost(o);

  const excludedReason = exclusion(p, o);
  const costBasis = net == null ? null : o.livingBasis === "opportunity" ? "full" : o.livingBasis === "country" ? "estimated" : "tuition_only";
  const evidence: EvidenceItem[] = [];
  if (excludedReason) evidence.push({ polarity: "negative", text: EXCLUSION_TEXT[excludedReason] });
  if (eligibility === "Not Eligible") {
    for (const d of detail.filter(x => x.outcome === "unmet"))
      evidence.push({ polarity: "negative", text: d.text, userValue: d.userValue, reqValue: d.reqValue });
  } else {
    const rel = await fieldRelations(db, p, o);
    if (rel.chosen >= 0.75) evidence.push({ polarity: "positive", text: "Strongly relevant to your chosen fields" });
    else if (rel.background >= 0.75 && rel.chosen < 0.5) evidence.push({ polarity: "positive", text: "Builds on your degree background" });
    else if (Math.max(rel.chosen, rel.background) >= 0.5) evidence.push({ polarity: "positive", text: "Related to your chosen fields" });
    else evidence.push({ polarity: "warning", text: "Not closely related to your chosen fields" });
    if (fit.Geographic.score != null) {
      const geoOk = fit.Geographic.score >= 70;
      evidence.push({ polarity: geoOk ? "positive" : "warning", text: geoOk ? "Country matches your preferences" : "Not one of your preferred countries" });
    }
    if (net != null) {
      const cap = p.maxAnnualTotalEur ?? p.availableFundsEur;
      const lo = netMin ?? net;
      const text = costBasis === "tuition_only"
        ? `Tuition after verified funding: €${net.toLocaleString()} a year (living costs not included yet)`
        : costBasis === "estimated" && lo < net
        ? `Estimated annual cost after verified funding: €${lo.toLocaleString()} to €${net.toLocaleString()} (tuition plus estimated living costs)`
        : `Estimated annual cost after verified funding: €${net.toLocaleString()}`;
      evidence.push({ polarity: cap == null || net <= cap ? "positive" : cap >= lo ? "warning" : "negative", text });
    }
    for (const d of detail.filter(x => x.strictness !== "hard" || x.unconfirmed))
      evidence.push({ polarity: d.outcome === "unmet" ? "negative" : d.unconfirmed || d.outcome === "unknown" ? "warning" : "positive", text: d.text, unconfirmed: d.unconfirmed });
  }

  const W = cfg.weights;
  const parts: Array<[number | null, number]> = [
    [fit.Academic.score, W.academic + W.course], [fit.Geographic.score, W.geographic], [fit.Financial.score, W.financial],
    [fit.Funding.score, W.funding], [fit.Language.score, W.language],
  ];
  const usable = parts.filter((x): x is [number, number] => x[0] != null);
  const wsum = usable.reduce((t, [, w]) => t + w, 0);
  const avg = wsum ? usable.reduce((t, [x, w]) => t + x * w, 0) / wsum : 0;
  const urgency = o.deadlineDays != null && o.deadlineDays >= 0 && o.deadlineDays <= cfg.thresholds.deadline_urgency_days ? 4 : 0;
  const hardRows = detail.filter(d => d.strictness === "hard");
  const verifiedBonus = hardRows.length ? 5 * hardRows.filter(d => d.verified).length / hardRows.length : 0;
  const rankKey = excludedReason ? -1000 : TIER[eligibility] * 1000 + avg + urgency + verifiedBonus;

  return { userId, opportunityId, profileVersion: p.profileVersion, configVersion: cfg.version, eligibility, eligibilityDetail: detail, fit, evidence, netCostEur: net, netCostMinEur: netMin, costBasis, excludedReason, rankKey };
}

export async function saveDecision(db: Db, d: DecisionResult): Promise<void> {
  await db.query(
    `insert into decision_results (user_id, opportunity_id, profile_version, config_version, eligibility, eligibility_detail, fit, evidence, net_cost_eur, rank_key, excluded_reason, cost_basis, net_cost_min_eur, computed_at)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,now())
     on conflict (user_id, opportunity_id) do update set
       profile_version=$3, config_version=$4, eligibility=$5, eligibility_detail=$6, fit=$7, evidence=$8, net_cost_eur=$9, rank_key=$10, excluded_reason=$11, cost_basis=$12, net_cost_min_eur=$13, computed_at=now()`,
    [d.userId, d.opportunityId, d.profileVersion, d.configVersion, d.eligibility, JSON.stringify(d.eligibilityDetail), JSON.stringify(d.fit), JSON.stringify(d.evidence), d.netCostEur, d.rankKey, d.excludedReason, d.costBasis, d.netCostMinEur]);
}

const FLOOR = 500;

const levelOk = (u: string) => `coalesce((select p.target_degree_level from preferences p where p.user_id=${u}) not in ('bachelor','master','phd') or o.degree_level not in ('bachelor','master','phd')
  or o.degree_level = (select p.target_degree_level from preferences p where p.user_id=${u}), true)`;
const skipped = (u: string) => `(exists (select 1 from pref_locations l where l.user_id=${u} and l.country_id=o.country_id and l.role='excluded')
  or exists (select 1 from pref_fields f where f.user_id=${u} and f.field_id=o.field_id and f.role='excluded'))`;
const inCountry = (u: string) => `exists (select 1 from pref_locations l where l.user_id=${u} and l.country_id=o.country_id and l.role<>'excluded')`;
const studied = (u: string) => `select e.field_id from education_records e where e.user_id=${u} and e.field_id is not null`;
const discipline = (u: string) => `${studied(u)} union all select f.field_id from pref_fields f
  where f.user_id=${u} and f.role<>'excluded' and not exists (${studied(u)})`;
const inField = (u: string) => `exists (select 1 from (${discipline(u)}) d where d.field_id=o.field_id
  or exists (select 1 from field_relations r where (r.field_a=d.field_id and r.field_b=o.field_id) or (r.field_b=d.field_id and r.field_a=o.field_id)))`;
const fits = (u: string) => `(${levelOk(u)} and not ${skipped(u)} and ${inField(u)} and ${inCountry(u)})`;

async function shortlist(db: Db, userId: string): Promise<number[]> {
  const all = (await db.query(`select o.id from opportunities o where o.status='active' and ${fits("$1")} order by o.id`, [userId])).rows;
  const rows = all.length ? all : (await db.query(
    `select o.id from opportunities o where o.status='active' and ${inField("$1")}
      order by ${skipped("$1")}, ${levelOk("$1")} desc, ${inCountry("$1")} desc, o.id limit ${FLOOR}`, [userId])).rows;
  return rows.map((r: any) => r.id);
}

async function wanted(db: Db, userId: string, opportunityId: number): Promise<boolean> {
  const r = (await db.query(
    `select (select count(*) from decision_results d where d.user_id=$1)::int as n,
            exists (select 1 from decision_results d where d.user_id=$1 and d.opportunity_id=$2) as has,
            ${fits("$1")} as fits, ${inField("$1")} as related
       from opportunities o where o.id=$2`, [userId, opportunityId])).rows[0];
  if (!r || !r.related) return false;
  if (r.has || r.fits) return true;
  if (r.n >= FLOOR) return false;
  return !(await db.query(`select 1 from opportunities o where o.status='active' and ${fits("$1")} limit 1`, [userId])).rows.length;
}

export async function recomputeUser(db: Db, userId: string, now = new Date()): Promise<number> {
  const loaded = { cfg: await activeConfig(db), p: await loadProfileBundle(db, userId) };
  const ids = await shortlist(db, userId);
  for (const id of ids) await saveDecision(db, await computeDecision(db, userId, id, now, loaded));
  await db.query(`delete from decision_results where user_id=$1 and not (opportunity_id = any($2::int[]))`, [userId, ids]);
  return ids.length;
}

export async function recomputeOpportunity(db: Db, opportunityId: number, now = new Date()): Promise<string[]> {
  const live = await db.query(`select 1 from opportunities where id=$1 and status='active'`, [opportunityId]);
  if (!live.rows.length) return [];
  const users = (await db.query(
    `select u.id from users u join user_profiles p on p.user_id = u.id where u.deleted_at is null`)).rows;
  const done: string[] = [];
  for (const u of users) {
    if (!(await wanted(db, u.id, opportunityId))) continue;
    await saveDecision(db, await computeDecision(db, u.id, opportunityId, now));
    done.push(u.id);
  }
  return done;
}

export async function catchUp(db: Db): Promise<number> {
  const rows = (await db.query(
    `select u.id from users u join user_profiles p on p.user_id = u.id
      where u.deleted_at is null
        and (select count(*) from decision_results d where d.user_id = u.id)
          < coalesce(nullif((select count(*) from opportunities o where o.status='active' and ${fits("u.id")}), 0),
              least(${FLOOR}, (select count(*) from opportunities o where o.status='active' and ${inField("u.id")})))`)).rows;
  for (const u of rows) await queueUser(db, u.id);
  return rows.length;
}

export async function dashboardFor(db: Db, userId: string, limit = 20) {
  return (await db.query(
    `select dr.*, o.title, o.type, o.country_id, o.degree_level, u.name as university, u.city, u.logo_url, c.name as country,
            pd.duration_months, pd.tuition_amount::float8 as tuition_amount, pd.tuition_currency, pd.tuition_period,
            exists (select 1 from saved_opportunities s where s.user_id = dr.user_id and s.opportunity_id = dr.opportunity_id) as saved
       from decision_results dr join opportunities o on o.id = dr.opportunity_id join countries c on c.id = o.country_id
       left join universities u on u.id = o.university_id left join program_details pd on pd.opportunity_id = o.id
      where dr.user_id = $1 and dr.excluded_reason is null and ${inField("$1")} order by dr.rank_key desc limit $2`, [userId, limit])).rows;
}
