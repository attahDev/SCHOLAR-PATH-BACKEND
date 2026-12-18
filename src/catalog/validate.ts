import type { Db } from "../db.js";

export const DEGREE_LEVELS = ["bachelor", "master", "phd", "research", "short_course", "other"];
const CLASSIFICATIONS = ["first_class", "second_class_upper", "second_class_lower", "third_class", "pass", "distinction", "merit"];
const FUNDING = ["full", "partial", "waiver", "stipend", "assistantship"];
const DEADLINE_TYPES = ["admission", "scholarship", "early", "final"];
const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
const isDate = (x: unknown) => typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) && !isNaN(Date.parse(x));
const isUrl = (x: unknown) => { try { return typeof x === "string" && /^https?:$/.test(new URL(x).protocol); } catch { return false; } };

export async function validateStaged(db: Db, p: any): Promise<string[]> {
  const e: string[] = [];
  const need = (ok: boolean, msg: string) => { if (!ok) e.push(msg); };
  need(p && typeof p === "object", "Record is empty");
  if (!p || typeof p !== "object") return e;

  need(["program", "scholarship"].includes(p.type), "type must be program or scholarship");
  need(typeof p.title === "string" && p.title.trim().length > 2, "title is required");
  need(DEGREE_LEVELS.includes(p.degreeLevel), "degreeLevel is invalid");
  need(isUrl(p.source?.url), "source.url must be a valid http(s) URL. Every opportunity needs a source");
  need(["university", "government", "scholarship_org", "admissions_portal", "intl_student_portal", "third_party"].includes(p.source?.type), "source.type is invalid");
  if (p.sponsored) need(typeof p.sponsorLabel === "string" && p.sponsorLabel.length > 0, "sponsored opportunities must carry a sponsorLabel");
  if (p.applicationUrl != null) need(isUrl(p.applicationUrl), "applicationUrl must be a valid URL");
  if (p.type === "program") need(p.university?.name && p.university?.countryIso2, "programs need university.name and university.countryIso2");
  for (const k of ["logoUrl", "website", "admissionsUrl"]) if (p.university?.[k] != null) need(isUrl(p.university[k]), `university.${k} must be a valid URL`);
  if (p.type === "scholarship") need(p.university?.name || p.providerName, "scholarships need a university or providerName");

  const iso = p.countryIso2 ?? p.university?.countryIso2;
  if (!iso) e.push("countryIso2 is required");
  else if (!(await db.query(`select 1 from countries where iso2 = $1`, [iso])).rows.length) e.push(`Unknown country ${iso}`);
  if (!p.fieldSlug || !(await db.query(`select 1 from fields where slug = $1`, [p.fieldSlug])).rows.length) e.push(`Unknown fieldSlug ${p.fieldSlug ?? ""}`.trim());

  if (p.type === "program" && p.program) {
    const g = p.program;
    if (g.tuitionAmount != null) {
      need(isNum(g.tuitionAmount) && g.tuitionAmount >= 0, "tuitionAmount must be a non-negative number");
      need(/^[A-Z]{3}$/.test(g.tuitionCurrency ?? ""), "tuitionCurrency (3-letter code) is required with tuitionAmount");
      need(["year", "semester", "total"].includes(g.tuitionPeriod), "tuitionPeriod is required with tuitionAmount");
    }
    if (g.durationMonths != null) need(Number.isInteger(g.durationMonths) && g.durationMonths > 0, "durationMonths must be a positive integer");
    if (g.ects != null) need(Number.isInteger(g.ects) && g.ects > 0, "ects must be a positive integer");
    if (g.applicationFee != null) {
      need(isNum(g.applicationFee) && g.applicationFee >= 0, "applicationFee must be a non-negative number");
      need(/^[A-Z]{3}$/.test(g.applicationFeeCurrency ?? ""), "applicationFeeCurrency is required with applicationFee");
    }
    if (g.delivery != null) need(["on_campus", "online", "hybrid"].includes(g.delivery), "delivery must be on_campus, online or hybrid");
    if (g.studyMode != null) need(["full_time", "part_time", "either"].includes(g.studyMode), "studyMode must be full_time, part_time or either");
  }
  if (p.type === "scholarship") {
    need(FUNDING.includes(p.scholarship?.fundingType), "scholarship.fundingType is required");
    if (p.scholarship?.amount != null) {
      need(isNum(p.scholarship.amount) && p.scholarship.amount >= 0, "scholarship.amount must be a non-negative number");
      need(/^[A-Z]{3}$/.test(p.scholarship.currency ?? ""), "scholarship.currency is required with amount");
      need(["year", "month", "total"].includes(p.scholarship.amountPeriod), "scholarship.amountPeriod is required with amount");
    }
  }

  for (const [i, d] of (p.deadlines ?? []).entries()) {
    need(DEADLINE_TYPES.includes(d.type), `deadlines[${i}].type is invalid`);
    for (const k of ["opensOn", "closesOn"]) if (d[k] != null) need(isDate(d[k]), `deadlines[${i}].${k} must be YYYY-MM-DD`);
    if (isDate(d.opensOn) && isDate(d.closesOn)) need(d.opensOn <= d.closesOn, `deadlines[${i}] opens after it closes`);
  }
  for (const [i, r] of (p.requirements ?? []).entries()) e.push(...(await requirementErrors(db, r, i)));
  return e;
}

async function requirementErrors(db: Db, r: any, i: number): Promise<string[]> {
  const e: string[] = [], at = `requirements[${i}]`, v = r?.value ?? {};
  const need = (ok: boolean, msg: string) => { if (!ok) e.push(`${at} (${r?.kind}): ${msg}`); };
  need(["hard", "soft", "preferred"].includes(r?.strictness ?? "hard"), "strictness must be hard, soft or preferred");
  switch (r?.kind) {
    case "min_gpa": need(isNum(v.value) && isNum(v.scale) && v.scale > 0 && v.value >= 0 && v.value <= v.scale, "value and scale required, and value cannot exceed scale"); need((r.operator ?? ">=") === ">=", "operator must be >="); break;
    case "min_classification": need(CLASSIFICATIONS.includes(v.value), "unknown classification"); break;
    case "ielts_min": need(isNum(v.overall) && v.overall >= 0 && v.overall <= 9, "overall must be between 0 and 9"); break;
    case "toefl_min": need(isNum(v.overall) && v.overall >= 0 && v.overall <= 120, "overall must be between 0 and 120"); break;
    case "english_medium_accepted": need(typeof v.value === "boolean", "value must be true or false"); break;
    case "min_work_years": need(isNum(v.value) && v.value >= 0, "value must be a non-negative number"); break;
    case "required_document": need(typeof v.doc === "string" && v.doc.length > 0, "doc is required"); break;
    case "research_experience": need(typeof v.required === "boolean", "required must be true or false"); break;
    case "min_degree_level": need(["bachelor", "master", "phd"].includes(v.value), "value must be bachelor, master or phd"); break;
    case "application_component": need(typeof v.component === "string" && v.component.length > 0, "component is required"); break;
    case "eligible_nationalities": {
      need(["in", "not_in"].includes(r.operator ?? "in"), "operator must be in or not_in");
      const list: string[] = Array.isArray(v.countryIso2) ? v.countryIso2 : [];
      need(list.length > 0, "countryIso2 list is required");
      for (const c of list) if (!(await db.query(`select 1 from countries where iso2 = $1`, [c])).rows.length) e.push(`${at}: unknown country ${c}`);
      break;
    }
    case "eligible_degree_fields": {
      const list: string[] = Array.isArray(v.fieldSlugs) ? v.fieldSlugs : [];
      need(list.length > 0, "fieldSlugs list is required");
      for (const s of list) if (!(await db.query(`select 1 from fields where slug = $1`, [s])).rows.length) e.push(`${at}: unknown field ${s}`);
      break;
    }
    case "prerequisite_subjects": {
      const list: string[] = Array.isArray(v.subjects) ? v.subjects : [];
      need(list.length > 0, "subjects list is required");
      for (const s of list) if (!(await db.query(`select 1 from subject_taxonomy where slug = $1`, [s])).rows.length) e.push(`${at}: unknown subject ${s}`);
      break;
    }
    default: e.push(`${at}: unknown requirement kind ${r?.kind}`);
  }
  return e;
}
