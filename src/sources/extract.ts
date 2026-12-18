import type { Llm } from "../ai/gemini.js";

export interface PageInfo { url: string; text: string; school?: string | null; countryIso2?: string | null; sourceType: string; logo?: string | null }
export interface Extracted { relevant: boolean; record?: any; confidence: number; warnings: string[] }

const SYSTEM = (fields: string[]) => `You read one web page from a university or scholarship provider and turn it into a structured record. Reply with JSON only.

Rules:
- Use only what the page states. If something is not on the page, leave it out. Never guess or fill in typical values.
- If the page is not about one specific degree programme or scholarship (for example a news item, a list of many programmes, or a general admissions page), reply {"relevant": false}.
- Dates must be YYYY-MM-DD. If only a month is given, leave the date out and put the wording in the deadline note.
- Money is a plain number with a 3-letter currency code. Say whether it is per year, per semester or in total.
- fieldSlug must be exactly one of: ${fields.join(", ")}. Pick the closest one.
- degreeLevel is one of: bachelor, master, phd, research, short_course, other.
- For each requirement, copy the short original wording into originalText.

Reply shape:
{"relevant": true, "confidence": 0.0 to 1.0,
 "record": {
  "type": "program" or "scholarship",
  "title": string, "degreeLevel": string, "fieldSlug": string,
  "description": 2 to 3 sentences in your own words saying what the programme is and who it suits. Do not copy sentences from the page.,
  "applicationUrl": link to apply if the page has one,
  "university": {"name": string, "countryIso2": 2-letter code, "city": string, "website": the school's main website, "admissionsUrl": the school's admissions page for international students},
  "providerName": string (scholarships only),
  "program": {"durationMonths": integer, "ects": integer credits, "tuitionAmount": number (the fee for international or non-EU students if the page separates them), "tuitionCurrency": "EUR", "tuitionPeriod": "year"|"semester"|"total", "applicationFee": number, "applicationFeeCurrency": "EUR", "language": language of instruction, "delivery": "on_campus"|"online"|"hybrid", "studyMode": "full_time"|"part_time"|"either", "outline": the main subjects or modules, in your own words, as a short comma separated list under 400 characters},
  "scholarship": {"fundingType": "full"|"partial"|"waiver"|"stipend"|"assistantship", "amount": number, "currency": string, "amountPeriod": "year"|"month"|"total", "covers": {"tuition": bool, "living": bool, "accommodation": bool, "travel": bool, "insurance": bool}},
  "requirements": [{"kind": one of min_gpa|min_classification|ielts_min|toefl_min|english_medium_accepted|min_work_years|required_document|research_experience|min_degree_level|application_component|eligible_nationalities|eligible_degree_fields|prerequisite_subjects, "operator": optional, "value": object, "strictness": "hard"|"soft"|"preferred", "originalText": string}],
  "deadlines": [{"type": "admission"|"scholarship"|"early"|"final", "opensOn": date, "closesOn": date, "intake": string, "rolling": bool, "note": string}]
 }}

Requirement value shapes: min_gpa {"value": 3.0, "scale": 4}; min_classification {"value": "second_class_upper"}; ielts_min {"overall": 6.5}; toefl_min {"overall": 90}; english_medium_accepted {"value": true}; min_work_years {"value": 2}; required_document {"doc": "cv"}; research_experience {"required": true}; min_degree_level {"value": "bachelor"}; application_component {"component": "motivation letter"}; eligible_nationalities {"countryIso2": ["NG"]}; eligible_degree_fields {"fieldSlugs": [...]}.
Include only requirements the page states.`;

const strip = (v: any): any => {
  if (Array.isArray(v)) return v.map(strip).filter(x => x !== undefined);
  if (v && typeof v === "object") {
    const o: any = {};
    for (const [k, x] of Object.entries(v)) { const c = strip(x); if (c !== undefined && c !== null && c !== "") o[k] = c; }
    return o;
  }
  return v === null ? undefined : v;
};

export function groundingWarnings(rec: any, text: string): string[] {
  const out: string[] = [];
  const flat = text.replace(/[\s,.'’]/g, "");
  const nums: Array<[string, unknown]> = [["tuition", rec.program?.tuitionAmount], ["funding amount", rec.scholarship?.amount]];
  for (const [label, n] of nums) if (typeof n === "number" && n > 0 && !flat.includes(String(n).replace(".", ""))) out.push(`The ${label} ${n} does not appear on the page`);
  for (const d of rec.deadlines ?? []) {
    if (typeof d.closesOn !== "string") continue;
    const [y, m, day] = d.closesOn.split("-");
    if (!text.includes(y) || !new RegExp(`(^|\\D)0?${Number(day)}(\\D|$)`).test(text)) out.push(`The deadline ${d.closesOn} does not appear on the page`);
  }
  return out;
}

export async function extractRecord(llm: Llm, page: PageInfo, fields: string[]): Promise<Extracted> {
  const raw = await llm.gen(SYSTEM(fields), `Page address: ${page.url}\n\n${page.text.slice(0, 24000)}`, true, 4096);
  let j: any;
  try { j = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); }
  catch { throw new Error("The AI reply was not valid JSON"); }
  if (!j || j.relevant === false || !j.record || typeof j.record !== "object") return { relevant: false, confidence: 0, warnings: [] };

  const rec = strip(j.record);
  if (Array.isArray(rec.requirements)) rec.requirements = rec.requirements.filter((r: any) => r && r.kind && r.value && typeof r.value === "object" && Object.keys(r.value).length);
  rec.source = { url: page.url, type: page.sourceType };
  if (rec.type === "program") {
    rec.university = { ...(rec.university ?? {}) };
    if (page.logo) rec.university.logoUrl = page.logo;
    for (const k of ["website", "admissionsUrl"]) if (rec.university[k] && !/^https?:\/\//i.test(rec.university[k])) delete rec.university[k];
    if (page.school) rec.university.name = page.school;
    if (page.countryIso2) rec.university.countryIso2 = page.countryIso2;
  } else if (page.countryIso2) rec.countryIso2 = page.countryIso2;
  if (rec.type === "scholarship" && page.school && !rec.providerName && !rec.university?.name) rec.providerName = page.school;

  const warnings = groundingWarnings(rec, page.text);
  const base = Math.min(1, Math.max(0, Number(j.confidence) || 0.5));
  return { relevant: true, record: rec, confidence: Math.round(Math.max(0.05, base - 0.25 * warnings.length) * 100) / 100, warnings };
}
