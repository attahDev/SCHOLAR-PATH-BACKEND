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

export interface NetCost { gross: number | null; net: number | null }

/** Only VERIFIED funding is subtracted from cost, per decision-logic-v2 §3.3 (financial fit) and §2.1 rule 2. */
export function computeNetCost(o: OpportunityBundle): NetCost {
  if (o.tuitionEur == null) return { gross: null, net: null };
  const gross = o.tuitionEur + (o.livingEur ?? 0);
  const verifiedFunding = o.fundingStatus === "verified" ? (o.fundingAmountEur ?? (o.fundingType === "full" ? gross : 0)) : 0;
  return { gross, net: Math.max(0, gross - verifiedFunding) };
}

export async function computeFit(db: Db, p: ProfileBundle, o: OpportunityBundle, cfg: { weights: Weights; thresholds: Thresholds }): Promise<Fit> {
  const candidateFields = [...p.prefFields.primary, ...p.prefFields.related, ...p.degreeFieldIds];
  const relation = await bestFieldRelation(db, o.fieldId, candidateFields);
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

  const { net } = computeNetCost(o);
  const budget = p.maxAnnualTotalEur;
  const financial = net == null ? null : budget == null ? 100 : net <= budget ? 100 : Math.max(0, Math.round(100 - ((net - budget) / Math.max(budget, 1000)) * 100));

  const fundingScore = FUNDING_MATRIX[p.fundingPref]?.[o.fundingType] ?? FUNDING_MATRIX.no_preference[o.fundingType];

  const langReq = o.requirements.find(r => r.kind === "ielts_min" || r.kind === "toefl_min");
  let language = 100, langConfidence: "high" | "medium" | "low" = "high";
  if (langReq) {
    const type = langReq.kind === "ielts_min" ? "ielts" : "toefl";
    const t = p.languageTests.find(x => x.type === type && x.overall != null);
    if (t) { language = t.overall! >= langReq.value.overall ? 100 : 20; langConfidence = "high"; }
    else if (p.englishMedium) { language = 85; langConfidence = "medium"; }
    else { language = 40; langConfidence = "low"; }
  }

  const excluded = p.prefCountries.excluded.includes(o.countryId);
  const geographic = excluded ? 0 : p.anywhere ? 100 : p.prefCountries.preferred.includes(o.countryId) ? 100 : p.prefCountries.acceptable.includes(o.countryId) ? 70 : (p.prefCountries.preferred.length || p.prefCountries.acceptable.length) ? 40 : 100;

  return {
    Academic: { score: academic, band: band(academic, cfg.thresholds), confidence: relationConfidence },
    Financial: { score: financial, band: band(financial, cfg.thresholds), confidence: net == null ? "low" : o.fundingStatus === "verified" || o.fundingType === "none" ? "high" : "medium" },
    Funding: { score: fundingScore, band: band(fundingScore, cfg.thresholds), confidence: o.fundingStatus === "verified" ? "high" : "medium" },
    Language: { score: language, band: band(language, cfg.thresholds), confidence: langConfidence },
    Geographic: { score: geographic, band: band(geographic, cfg.thresholds), confidence: "high" },
  };
}
