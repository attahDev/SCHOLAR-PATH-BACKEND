import type { Db } from "../db.js";
import { AppsError } from "./common.js";
import { loadOpportunityBundle } from "../decision/opportunityBundle.js";
import { computeDecision } from "../decision/engine.js";

export interface CompareRow { label: string; values: string[] }
export interface CompareResult { opportunities: Array<{ id: number; title: string }>; rows: CompareRow[] }

const money = (n: number | null | undefined) => n == null ? "Not provided" : `€${n.toLocaleString()}`;
const fundingLabel: Record<string, string> = { full: "Full", partial: "Partial", waiver: "Tuition waiver", stipend: "Stipend", assistantship: "Assistantship", none: "None found" };

/**
 * Side-by-side comparison for 2-3 opportunities. Deliberately produces no "winner" and no
 * aggregate score (decision-logic-v2 §3.8) -- missing data reads "Not provided" / "No published
 * cutoff" rather than a blank cell, so the absence of information is never confused with a "no".
 */
export async function compareOpportunities(db: Db, userId: string, opportunityIds: number[]): Promise<CompareResult> {
  if (opportunityIds.length < 2 || opportunityIds.length > 3) throw new AppsError("INVALID", "Compare 2 or 3 opportunities at a time");
  const exists = (await db.query(`select id from opportunities where id = any($1::int[])`, [opportunityIds])).rows.map((r: any) => r.id);
  const missing = opportunityIds.filter(id => !exists.includes(id));
  if (missing.length) throw new AppsError("NOT_FOUND", `Opportunity not found: ${missing.join(", ")}`);
  const bundles = await Promise.all(opportunityIds.map(id => loadOpportunityBundle(db, id)));
  const decisions = await Promise.all(opportunityIds.map(id => computeDecision(db, userId, id)));
  const titles = (await db.query(`select id, title from opportunities where id = any($1::int[])`, [opportunityIds])).rows;
  const titleOf = (id: number) => titles.find((t: any) => t.id === id)?.title ?? `#${id}`;

  const rows: CompareRow[] = [
    { label: "Tuition", values: bundles.map(b => money(b.tuitionEur)) },
    { label: "Living estimate", values: bundles.map(b => b.livingEur != null ? money(b.livingEur) : "Not provided") },
    { label: "Estimated total", values: bundles.map((b, i) => decisions[i].netCostEur != null ? money(decisions[i].netCostEur) : "Not provided") },
    { label: "Academic requirement", values: bundles.map(b => { const g = b.requirements.find(r => r.kind === "min_gpa"); return g ? `${g.value.value}/${g.value.scale}` : "No published cutoff"; }) },
    { label: "Funding", values: bundles.map(b => fundingLabel[b.fundingType] ?? "None found") },
    { label: "Deadline", values: bundles.map(b => b.rolling ? "Rolling" : b.closesOn ?? "Not provided") },
    { label: "Eligibility", values: decisions.map(d => d.eligibility) },
    ...(["Academic", "Financial", "Funding", "Language", "Geographic"] as const).map(k => ({
      label: `${k} fit`, values: decisions.map(d => d.fit[k].band === "NA" ? "Not enough data" : d.fit[k].band),
    })),
  ];
  return { opportunities: opportunityIds.map(id => ({ id, title: titleOf(id) })), rows };
}
