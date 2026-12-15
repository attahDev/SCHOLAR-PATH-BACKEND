import type { Db } from "../db.js";
import type { ProfileBundle } from "./profileBundle.js";
import type { OpportunityBundle } from "./opportunityBundle.js";
import type { Weights, Thresholds } from "./config.js";
import { bestFieldRelation } from "./fieldRelation.js";

export type Band = "High" | "Medium" | "Low" | "NA";
export interface Dim { score: number | null; band: Band; confidence: "high" | "medium" | "low" }
export interface Fit { Academic: Dim; Financial: Dim; Funding: Dim; Language: Dim; Geographic: Dim }

const band = (n: number | null, t: Thresholds): Band => n == null ? "NA" : n >= t.fit_high ? "High" : n >= t.fit_medium ? "Medium" : "Low";

const FUNDING_MATRIX: Record<string, Record<string, number>> = {
  full_only: { full: 100, partial: 0, waiver: 0, stipend: 0, assistantship: 0, none: 20 },
  full_pref: { full: 100, partial: 65, waiver: 55, stipend: 55, assistantship: 55, none: 30 },
  partial_ok: { full: 100, partial: 100, waiver: 90, stipend: 90, assistantship: 90, none: 40 },
  waiver_ok: { full: 100, partial: 90, waiver: 100, stipend: 80, assistantship: 80, none: 40 },
  self: { full: 100, partial: 100, waiver: 100, stipend: 100, assistantship: 100, none: 100 },
  no_preference: { full: 100, partial: 80, waiver: 80, stipend: 80, assistantship: 80, none: 60 },
};

export interface NetCost { gross: number | null; net: number | null; netMin: number | null }

export function computeNetCost(o: OpportunityBundle): NetCost {
  if (o.tuitionEur == null) return { gross: null, net: null, netMin: null };
  const mid = o.tuitionEur + (o.livingEur ?? 0);
  const low = o.tuitionEur + (o.livingMinEur ?? o.livingEur ?? 0);
  const verified = o.fundingStatus === "verified";
  const off = (g: number) => (verified ? (o.fundingAmountEur ?? (o.fundingType === "full" ? g : 0)) : 0);
  return { gross: mid, net: Math.max(0, mid - off(mid)), netMin: Math.max(0, low - off(low)) };
}

export async function fieldRelations(db: Db, p: ProfileBundle, o: OpportunityBundle): Promise<{ chosen: number; background: number }> {
  return {
    chosen: await bestFieldRelation(db, o.fieldId, [...p.prefFields.primary, ...p.prefFields.related]),
    background: await bestFieldRelation(db, o.fieldId, p.degreeFieldIds),
  };
}

export async function computeFit(db: Db, p: ProfileBundle, o: OpportunityBundle, cfg: { weights: Weights; thresholds: Thresholds }): Promise<Fit> {
  const rel = await fieldRelations(db, p, o);
  const relation = Math.max(rel.chosen, rel.background);
  const relationConfidence = p.prefFields.primary.length || p.prefFields.related.length ? "high" : p.degreeFieldIds.length ? "medium" : "low";

  const hasPrereq = o.requirements.some(r => r.kind === "prerequisite_subjects");
  let prereqCoverage: number | null = null;
  if (hasPrereq) {
    const req = o.requirements.find(r => r.kind === "prerequisite_subjects")!;
    const subjects: string[] = req.value?.subjects ?? [];
    if (subjects.length) {
      const rows = (await db.query(`select id from subject_taxonomy where slug = any($1::text[])`, [subjects])).rows;
      prereqCoverage = rows.length ? rows.filter((s: any) => p.coveredSubjectIds.has(s.id)).length / rows.length : null;
    }
  }
  const gpaReq = o.requirements.find(r => r.kind === "min_gpa");
  let headroom: number | null = null;
  if (gpaReq && p.gpa) {
    const need = gpaReq.value.value / gpaReq.value.scale, have = p.gpa.value / p.gpa.scale;
    headroom = Math.min(1, Math.max(0, (have - need + 0.1) / 0.2));
  }
  let aw = 60, asum = relation * 60;
  if (prereqCoverage != null) { aw += 25; asum += prereqCoverage * 25; }
  if (headroom != null) { aw += 15; asum += headroom * 15; }
  const academic = Math.round((asum / aw) * 100);

  const { net, netMin } = computeNetCost(o);
  const budget = p.maxAnnualTotalEur ?? p.availableFundsEur;
  const range = net != null && netMin != null && netMin < net;
  const over = (v: number) => (v - (budget ?? 0)) / Math.max(budget ?? 0, 1000) * 100;
  const financial = net == null || netMin == null || budget == null ? null
    : net <= budget ? 100
    : range && netMin <= budget ? 62
    : Math.max(0, Math.round((range ? 49 : 74) - over(range ? netMin : net)));

  const fundingScore = FUNDING_MATRIX[p.fundingPref]?.[o.fundingType] ?? FUNDING_MATRIX.no_preference[o.fundingType];

  const langReqs = o.requirements.filter(r => r.kind === "ielts_min" || r.kind === "toefl_min");
  let language: number | null = null, langConfidence: "high" | "medium" | "low" = "low";
  for (const r of langReqs) {
    const type = r.kind === "ielts_min" ? "ielts" : "toefl";
    const t = p.languageTests.find(x => x.type === type && x.overall != null);
    const [sc, cf] = t ? [t.overall! >= r.value.overall ? 100 : 20, "high" as const] : p.englishMedium ? [85, "medium" as const] : [40, "low" as const];
    if (language == null || sc > language) { language = sc; langConfidence = cf; }
  }

  const excluded = p.prefCountries.excluded.includes(o.countryId);
  const hasPref = p.prefCountries.preferred.length > 0 || p.prefCountries.acceptable.length > 0;
  const geographic = excluded ? 0 : p.anywhere ? 100 : p.prefCountries.preferred.includes(o.countryId) ? 100 : p.prefCountries.acceptable.includes(o.countryId) ? 70 : hasPref ? 40 : null;

  return {
    Academic: { score: academic, band: band(academic, cfg.thresholds), confidence: relationConfidence },
    Financial: { score: financial, band: band(financial, cfg.thresholds), confidence: net == null || !o.livingKnown ? "low" : o.fundingStatus === "verified" || o.fundingType === "none" ? "high" : "medium" },
    Funding: { score: fundingScore, band: band(fundingScore, cfg.thresholds), confidence: o.fundingStatus === "verified" ? "high" : "medium" },
    Language: { score: language, band: band(language, cfg.thresholds), confidence: langConfidence },
    Geographic: { score: geographic, band: band(geographic, cfg.thresholds), confidence: "high" },
  };
}
