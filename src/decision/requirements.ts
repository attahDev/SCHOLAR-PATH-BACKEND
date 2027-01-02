import { ukPct, GRADE_MARGIN } from "./grades.js";
import type { Db } from "../db.js";
import type { ProfileBundle } from "./profileBundle.js";
import type { ReqRow, VStatus } from "./opportunityBundle.js";

export type Outcome = "met" | "unmet" | "unknown";
export interface Evaluated { req: ReqRow; raw: Outcome; text: string; userValue: string; reqValue: string }

const CLASS_ORDER = ["third_class", "pass", "second_class_lower", "merit", "second_class_upper", "distinction", "first_class"];
const DEGREE_ORDER = ["secondary", "bachelor", "master", "phd"];

export async function evaluateRequirement(db: Db, r: ReqRow, p: ProfileBundle, indicativeMargin: number): Promise<Evaluated> {
  const v = r.value ?? {};
  switch (r.kind) {
    case "min_gpa": {
      if (!p.gpa) return { req: r, raw: "unknown", text: "No GPA on file to compare", userValue: "—", reqValue: `${v.value}/${v.scale}` };
      const same = v.scale === p.gpa.scale;
      const uPct = same ? null : await ukPct(db, p.gpa.countryIso2, p.gpa.value, p.gpa.scale);
      const rPct = same ? null : await ukPct(db, null, v.value, v.scale);
      let raw: Outcome, near = false;
      if (same) raw = p.gpa.value >= v.value ? "met" : "unmet";
      else if (uPct != null && rPct != null) {
        const diff = uPct - rPct;
        near = Math.abs(diff) <= GRADE_MARGIN;
        raw = near ? "unknown" : diff > 0 ? "met" : "unmet";
      } else {
        const userRatio = p.gpa.value / p.gpa.scale, reqRatio = v.value / v.scale;
        near = Math.abs(userRatio - reqRatio) <= indicativeMargin * reqRatio;
        raw = near ? "unknown" : userRatio >= reqRatio ? "met" : "unmet";
      }
      return { req: r, raw, userValue: `${p.gpa.value}/${p.gpa.scale}`, reqValue: `${v.value}/${v.scale}`,
        text: near ? "Close to the minimum; the scale conversion used to compare is only indicative"
          : raw === "met" ? "Your GPA meets the published minimum" : "Your GPA is below the published minimum" };
    }
    case "min_classification": {
      if (!p.gpa?.classification) return { req: r, raw: "unknown", text: "No degree classification on file", userValue: "—", reqValue: v.value };
      const u = CLASS_ORDER.indexOf(p.gpa.classification), need = CLASS_ORDER.indexOf(v.value);
      if (u < 0 || need < 0) return { req: r, raw: "unknown", text: "Classification could not be compared", userValue: p.gpa.classification, reqValue: v.value };
      return { req: r, raw: u >= need ? "met" : "unmet", userValue: p.gpa.classification, reqValue: v.value,
        text: u >= need ? "Your classification meets the requirement" : "Your classification is below the requirement" };
    }
    case "min_degree_level": {
      const need = DEGREE_ORDER.indexOf(v.value);
      const held = p.heldLevel ? DEGREE_ORDER.indexOf(p.heldLevel) : -1;
      const enrolled = p.enrolledLevel ? DEGREE_ORDER.indexOf(p.enrolledLevel) : -1;
      const userValue = p.heldLevel ? `${p.heldLevel} completed` : p.enrolledLevel ? `${p.enrolledLevel} in progress` : "—";
      if (need < 0 || (held < 0 && enrolled < 0)) return { req: r, raw: "unknown", text: "No education record to check the degree level against", userValue, reqValue: v.value };
      if (held >= need) return { req: r, raw: "met", text: "You hold the required degree level", userValue, reqValue: v.value };
      if (enrolled >= need) return { req: r, raw: "unknown", text: "Your degree is still in progress; this depends on your award date", userValue, reqValue: v.value };
      return { req: r, raw: "unmet", text: "You don't yet hold the required degree level", userValue, reqValue: v.value };
    }
    case "eligible_degree_fields": {
      const list: number[] = v.fieldSlugs ? await slugsToIds(db, v.fieldSlugs) : [];
      if (!list.length || !p.degreeFieldIds.length) return { req: r, raw: "unknown", userValue: p.degreeFieldIds.length ? "your degree field" : "—", reqValue: "listed eligible fields",
        text: list.length ? "No degree field on file to check against the eligible list" : "Eligible fields not specified" };
      const hit = p.degreeFieldIds.some(f => list.includes(f));
      return { req: r, raw: hit ? "met" : "unmet", userValue: "your degree field", reqValue: "listed eligible fields",
        text: hit ? "Your degree field is on the eligible list" : "Your degree field is not on the eligible list" };
    }
    case "eligible_nationalities": {
      const list: string[] = v.countryIso2 ?? [];
      if (!p.citizenshipIso2) return { req: r, raw: "unknown", text: "Citizenship not set", userValue: "—", reqValue: list.join(", ") };
      const inList = list.includes(p.citizenshipIso2);
      const eligible = r.operator === "not_in" ? !inList : inList;
      return { req: r, raw: eligible ? "met" : "unmet", userValue: p.citizenshipIso2, reqValue: `${r.operator} [${list.join(", ")}]`,
        text: eligible ? "Your nationality is eligible" : "Applicants of your nationality are not eligible" };
    }
    case "ielts_min": return testMin(r, p, "ielts", v.overall);
    case "toefl_min": return testMin(r, p, "toefl", v.overall);
    case "english_medium_accepted": {
      if (!p.englishMedium) return { req: r, raw: "unknown", text: "No English-medium degree claimed", userValue: "—", reqValue: "accepted" };
      return { req: r, raw: v.value ? "met" : "unknown", userValue: "English-taught degree claimed", reqValue: v.value ? "accepted" : "not confirmed accepted",
        text: v.value ? "Your English-taught degree may be accepted in place of a test" : "Whether an English-taught degree is accepted here is unclear" };
    }
    case "min_work_years": {
      if (p.workYears == null) return { req: r, raw: "unknown", text: "Add your work experience to your profile to check this", userValue: "—", reqValue: `${v.value} years` };
      const enough = p.workYears >= Number(v.value);
      return { req: r, raw: enough ? "met" : "unmet", userValue: `${p.workYears} years`, reqValue: `${v.value} years`, text: enough ? "You have enough work experience" : "This asks for more work experience than you have" };
    }
    case "required_document": return { req: r, raw: "unknown", text: `Requires: ${String(v.doc).replace(/_/g, " ")}`, userValue: "—", reqValue: v.doc };
    case "prerequisite_subjects": {
      const rows = (await db.query(`select id, slug from subject_taxonomy where slug = any($1::text[])`, [v.subjects ?? []])).rows;
      const missing = rows.filter((s: any) => !p.coveredSubjectIds.has(s.id)).map((s: any) => s.slug);
      if (!rows.length) return { req: r, raw: "unknown", text: "Prerequisite subjects not specified", userValue: "—", reqValue: "—" };
      if (missing.length === rows.length && p.coveredSubjectIds.size === 0) return { req: r, raw: "unknown", text: "No course data on file to check prerequisites", userValue: "no course data", reqValue: (v.subjects ?? []).join(", ") };
      return { req: r, raw: missing.length ? "unmet" : "met", userValue: `covers ${rows.length - missing.length}/${rows.length}`, reqValue: (v.subjects ?? []).join(", "),
        text: missing.length ? `Missing prerequisite subject: ${missing.join(", ").replace(/_/g, " ")}` : "Prerequisite subjects covered" };
    }
    case "research_experience": return { req: r, raw: v.required ? (p.hasResearchProposal ? "met" : "unmet") : "met", userValue: p.hasResearchProposal ? "has a proposal" : "no proposal on file", reqValue: v.required ? "required" : "not required", text: "Research experience/proposal" };
    case "application_component": return { req: r, raw: "unknown", text: `Application includes: ${v.component}`, userValue: "—", reqValue: v.component };
    default: return { req: r, raw: "unknown", text: "Unrecognized requirement", userValue: "—", reqValue: "—" };
  }
}

function testMin(r: ReqRow, p: ProfileBundle, type: string, need: number): Evaluated {
  const t = p.languageTests.find(x => x.type === type && x.overall != null);
  if (t) return { req: r, raw: t.overall! >= need ? "met" : "unmet", userValue: String(t.overall), reqValue: String(need),
    text: t.overall! >= need ? `${type.toUpperCase()} meets the requirement` : `${type.toUpperCase()} is below the requirement` };
  if (p.englishMedium) return { req: r, raw: "unknown", userValue: "no test, English-taught degree", reqValue: String(need),
    text: `${type.toUpperCase()} ${need} listed; your English-taught degree may be accepted — confirm with the university` };
  return { req: r, raw: "unknown", userValue: "no test on file", reqValue: String(need), text: `${type.toUpperCase()} ${need} required and no test is on file` };
}

async function slugsToIds(db: Db, slugs: string[]): Promise<number[]> {
  return (await db.query(`select id from fields where slug = any($1::text[])`, [slugs])).rows.map((r: any) => r.id);
}

export function gateByVerification(raw: Outcome, status: VStatus): { outcome: Outcome; unconfirmed: boolean } {
  if (status === "conflicting") return { outcome: "unknown", unconfirmed: false };
  if (status === "verified") return { outcome: raw, unconfirmed: false };
  if (raw === "unmet") return { outcome: "unknown", unconfirmed: false };
  if (raw === "met") return { outcome: "met", unconfirmed: true };
  return { outcome: "unknown", unconfirmed: false };
}
