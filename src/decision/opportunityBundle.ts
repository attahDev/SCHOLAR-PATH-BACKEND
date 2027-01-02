import type { Db } from "../db.js";
import { toEur, yearly } from "../money.js";

export type VStatus = "verified" | "needs_verification" | "expired" | "conflicting" | "not_provided";
export interface ReqRow { id: number; kind: string; operator: string; value: any; strictness: "hard" | "soft" | "preferred"; status: VStatus; sourceId: number | null }

export interface OpportunityBundle {
  id: number; type: "program" | "scholarship"; title: string; countryId: number; fieldId: number; degreeLevel: string;
  tuitionEur: number | null; livingEur: number | null; fundingType: "full" | "partial" | "waiver" | "stipend" | "assistantship" | "none";
  fundingAmountEur: number | null; fundingStatus: VStatus;
  requirements: ReqRow[]; delivery?: string | null; studyMode?: string | null;
  closesOn: string | null; deadlineStatus: VStatus; deadlineDays: number | null; rolling: boolean; closed: boolean; livingKnown: boolean; livingMinEur: number | null; livingBasis: "opportunity" | "country" | null;
}

const statusOf = (rows: any[], entityType: string, entityId: number, field: string): VStatus =>
  (rows.find(r => r.entity_type === entityType && r.entity_id === entityId && r.field_name === field)?.status as VStatus) ?? "not_provided";

export async function loadOpportunityBundle(db: Db, opportunityId: number, now = new Date()): Promise<OpportunityBundle> {
  const o = (await db.query(`select * from opportunities where id=$1`, [opportunityId])).rows[0];
  if (!o) throw new Error(`Opportunity ${opportunityId} not found`);
  const pd = (await db.query(`select * from program_details where opportunity_id=$1`, [opportunityId])).rows[0];
  const sd = (await db.query(`select * from scholarship_details where opportunity_id=$1`, [opportunityId])).rows[0];
  const reqs = (await db.query(`select * from requirements where opportunity_id=$1`, [opportunityId])).rows;
  const dls = (await db.query(`select *, closes_on::text as closes_text from deadlines where opportunity_id=$1 order by closes_on nulls last`, [opportunityId])).rows;
  const own = (await db.query(`select sum(amount_eur) as v from cost_estimates where opportunity_id=$1`, [opportunityId])).rows[0]?.v;
  const area = (await db.query(`select min_eur, mid_eur from country_living_costs where country_id=$1`, [o.country_id])).rows[0];
  const livingMid = own != null ? Number(own) : area ? Number(area.mid_eur) : null;
  const livingMin = own != null ? Number(own) : area ? Number(area.min_eur) : null;
  const livingBasis = own != null ? "opportunity" : area ? "country" : null;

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

  const today = now.toISOString().slice(0, 10);
  const open = dls.filter((d: any) => d.rolling || !d.closes_text || d.closes_text >= today);
  const chosen = open.find((d: any) => d.type === "admission") ?? open[0] ?? dls[0];
  const utc = (t: string) => Date.UTC(+t.slice(0, 4), +t.slice(5, 7) - 1, +t.slice(8, 10));
  const deadlineDays = chosen?.closes_text ? Math.round((utc(chosen.closes_text) - utc(today)) / 864e5) : null;
  const deadlineStatus = chosen ? statusOf(cur, "deadline", chosen.id, "closes_on") : "not_provided";

  const fundingType = sd?.funding_type ?? "none";
  return {
    id: o.id, type: o.type, title: o.title, countryId: o.country_id, fieldId: o.field_id, degreeLevel: o.degree_level,
    tuitionEur: pd?.tuition_amount != null ? yearly(Number(pd.tuition_amount), pd.tuition_currency, pd.tuition_period, pd.duration_months) : (sd ? 0 : null),
    livingEur: livingMid, livingMinEur: livingMin, livingBasis,
    fundingType, fundingAmountEur: sd?.amount == null ? null : sd.amount_period === "month" ? yearly(Number(sd.amount), sd.currency, "month", null) : toEur(Number(sd.amount), sd.currency), fundingStatus: statusOf(cur, "opportunity", opportunityId, "funding"),
    requirements, delivery: pd?.delivery ?? null, studyMode: pd?.study_mode ?? null, closesOn: chosen?.closes_text ?? null, deadlineStatus, deadlineDays, rolling: !!chosen?.rolling,
    closed: dls.length > 0 && open.length === 0, livingKnown: livingMid != null,
  };
}
