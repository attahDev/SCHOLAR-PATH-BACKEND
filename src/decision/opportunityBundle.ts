import type { Db } from "../db.js";

export type VStatus = "verified" | "needs_verification" | "expired" | "conflicting" | "not_provided";
export interface ReqRow { id: number; kind: string; operator: string; value: any; strictness: "hard" | "soft" | "preferred"; status: VStatus; sourceId: number | null }

export interface OpportunityBundle {
  id: number; type: "program" | "scholarship"; title: string; countryId: number; fieldId: number; degreeLevel: string;
  tuitionEur: number | null; livingEur: number | null; fundingType: "full" | "partial" | "waiver" | "stipend" | "assistantship" | "none";
  fundingAmountEur: number | null; fundingStatus: VStatus;
  requirements: ReqRow[];
  closesOn: string | null; deadlineStatus: VStatus; deadlineDays: number | null; rolling: boolean;
}

const statusOf = (rows: any[], entityType: string, entityId: number, field: string): VStatus =>
  (rows.find(r => r.entity_type === entityType && r.entity_id === entityId && r.field_name === field)?.status as VStatus) ?? "not_provided";

/** Loads one opportunity plus every piece of verification status the engine needs to judge it. */
export async function loadOpportunityBundle(db: Db, opportunityId: number, now = new Date()): Promise<OpportunityBundle> {
  const o = (await db.query(`select * from opportunities where id=$1`, [opportunityId])).rows[0];
  if (!o) throw new Error(`Opportunity ${opportunityId} not found`);
  const pd = (await db.query(`select * from program_details where opportunity_id=$1`, [opportunityId])).rows[0];
  const sd = (await db.query(`select * from scholarship_details where opportunity_id=$1`, [opportunityId])).rows[0];
  const reqs = (await db.query(`select * from requirements where opportunity_id=$1`, [opportunityId])).rows;
  const dls = (await db.query(`select * from deadlines where opportunity_id=$1 order by closes_on nulls last`, [opportunityId])).rows;
  const living = (await db.query(
    `select avg(amount_eur)::numeric as v from cost_estimates where opportunity_id=$1 or (country_id=$2 and opportunity_id is null)`,
    [opportunityId, o.country_id])).rows[0]?.v;

  const cur = (await db.query(
    `select entity_type, entity_id::int as entity_id, field_name, status from current_verification
      where (entity_type='opportunity' and entity_id=$1)
         or (entity_type='requirement' and entity_id = any($2::int[]))
         or (entity_type='deadline' and entity_id = any($3::int[]))`,
    [opportunityId, reqs.map((r: any) => r.id), dls.map((d: any) => d.id)])).rows;

  const requirements: ReqRow[] = reqs.map((r: any) => ({
    id: r.id, kind: r.kind, operator: r.operator, value: r.value, strictness: r.strictness,
    status: statusOf(cur, "requirement", r.id, "value"), sourceId: r.source_id,
  }));

  // Prefer the nearest still-open (or rolling) admission-type deadline; fall back to the nearest of any type.
  const open = dls.filter((d: any) => d.rolling || !d.closes_on || d.closes_on >= now.toISOString().slice(0, 10));
  const chosen = open.find((d: any) => d.type === "admission") ?? open[0] ?? dls[0];
  const deadlineDays = chosen?.closes_on ? Math.ceil((new Date(chosen.closes_on).getTime() - now.getTime()) / 864e5) : null;
  const deadlineStatus = chosen ? statusOf(cur, "deadline", chosen.id, "closes_on") : "not_provided";

  const fundingType = sd?.funding_type ?? "none";
  return {
    id: o.id, type: o.type, title: o.title, countryId: o.country_id, fieldId: o.field_id, degreeLevel: o.degree_level,
    tuitionEur: pd?.tuition_amount != null ? Number(pd.tuition_amount) : (sd ? 0 : null),
    livingEur: living != null ? Number(living) : null,
    fundingType, fundingAmountEur: sd?.amount != null ? Number(sd.amount) : null, fundingStatus: statusOf(cur, "opportunity", opportunityId, "funding"),
    requirements, closesOn: chosen?.closes_on ?? null, deadlineStatus, deadlineDays, rolling: !!chosen?.rolling,
  };
}
