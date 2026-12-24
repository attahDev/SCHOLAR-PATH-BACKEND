import type { Db } from "../db.js";
import type { Llm } from "../ai/types.js";
import { autoConfig } from "./config.js";
import { hashText } from "./fetch.js";
import { savePolicyPage, applySchoolPolicy, type Level } from "../catalog/school-policy.js";

const SYSTEM = `You read a university admissions page and report the university-wide rules for international applicants. Reply with JSON only:
{"scope":"university"|"faculty"|"programme","confidence":0.0-1.0,
"rules":[{"level":"all"|"bachelor"|"master"|"phd","kind":"ielts_min","overall":6.5},{"level":"...","kind":"toefl_min","overall":80},{"level":"...","kind":"min_gpa","value":3.0,"scale":4},{"level":"...","kind":"required_document","doc":"Certified transcripts"}],
"intakes":["February","July"],"applicationFee":{"amount":100,"currency":"AUD"}}
Rules: report only what the page states, and never guess a number that is not on the page. Give the general minimum that applies to most programmes, never an exception for one programme. Use "all" when the rule is for every level. "scope" is "university" only if the page applies to the whole university. If the page states no admissions rules, reply {"scope":"programme","rules":[],"confidence":0}.`;

export interface PolicyResult { relevant: boolean; rules: Array<{ level: Level; kind: string; value: any }>; intakes: string[]; applicationFee: { amount: number; currency: string } | null; confidence: number; dropped: number }

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const seen = (text: string, n: number) => text.includes(String(n)) || text.includes(n.toFixed(1));

// Accepts only values that look like real admissions rules and appear on the page. Anything else is dropped, never repaired.
export function cleanPolicy(raw: any, text: string): PolicyResult {
  const empty: PolicyResult = { relevant: false, rules: [], intakes: [], applicationFee: null, confidence: 0, dropped: 0 };
  if (!raw || typeof raw !== "object" || raw.scope !== "university") return empty;
  let dropped = 0;
  const rules: PolicyResult["rules"] = [];
  for (const r of Array.isArray(raw.rules) ? raw.rules.slice(0, 14) : []) {
    const level: Level | null = ["all", "bachelor", "master", "phd"].includes(r?.level) ? r.level : null;
    let value: any = null;
    if (level) {
      if (r.kind === "ielts_min") { const n = num(r.overall); if (n != null && n >= 4 && n <= 9 && n * 2 === Math.round(n * 2) && seen(text, n)) value = { overall: n }; }
      else if (r.kind === "toefl_min") { const n = num(r.overall); if (n != null && n >= 30 && n <= 120 && Number.isInteger(n) && seen(text, n)) value = { overall: n }; }
      else if (r.kind === "min_gpa") { const v = num(r.value), s = num(r.scale); if (v != null && s != null && [4, 4.3, 5, 7, 10, 20, 100].includes(s) && v > 0 && v <= s && seen(text, v)) value = { value: v, scale: s }; }
      else if (r.kind === "required_document") { const d = typeof r.doc === "string" ? r.doc.trim() : ""; if (d.length >= 3 && d.length <= 120) value = { doc: d }; }
    }
    if (value) rules.push({ level: level!, kind: r.kind, value }); else dropped++;
  }
  const intakes = (Array.isArray(raw.intakes) ? raw.intakes : []).filter((i: unknown) => typeof i === "string" && i.length >= 3 && i.length <= 30).slice(0, 6) as string[];
  const f = raw.applicationFee;
  const fee = f && num(f.amount) != null && num(f.amount)! > 0 && num(f.amount)! < 5000 && /^[A-Z]{3}$/.test(String(f.currency)) && seen(text, num(f.amount)!) ? { amount: num(f.amount)!, currency: f.currency } : null;
  const base = Math.min(Math.max(num(raw.confidence) ?? 0.5, 0), 1);
  const confidence = Math.round(Math.max(0.05, base - 0.25 * dropped) * 100) / 100;
  return { relevant: rules.length > 0 || intakes.length > 0 || fee != null, rules, intakes, applicationFee: fee, confidence, dropped };
}

export async function extractPolicy(llm: Llm, page: { url: string; text: string; school?: string | null }): Promise<PolicyResult> {
  const reply = await llm.gen(SYSTEM, `School: ${page.school ?? "unknown"}\nPage: ${page.url}\n\n${page.text.slice(0, autoConfig.pageChars)}`, true, 1500);
  let raw: any = null;
  try { raw = JSON.parse(reply.replace(/^```(?:json)?\s*|\s*```$/g, "").trim()); } catch { return { relevant: false, rules: [], intakes: [], applicationFee: null, confidence: 0, dropped: 0 }; }
  return cleanPolicy(raw, page.text);
}

// How likely a link is to be a school's own English-requirements or admissions page. Used to find them on a school's site.
export function policyScore(url: string): number {
  let p: string; try { p = new URL(url).pathname.toLowerCase(); } catch { return 0; }
  if (/\.(pdf|jpe?g|png|gif|zip|docx?)$/.test(p)) return 0;
  let s = 0;
  if (/english[-_ ]?(language)?[-_ ]?(requirements?|proficiency|entry|tests?)|language[-_ ]requirements?|(^|[-_/])(ielts|toefl)([-_/]|$)/.test(p)) s += 4;
  if (/(entry|admission|admissions|academic)[-_ ]requirements?/.test(p)) s += 4;
  if (/international[-_ ]?(students?|admissions?|applicants?)?/.test(p)) s += 2;
  if (/(^|\/)admissions?(\/|$|-)/.test(p)) s += 2;
  if (/(^|\/)(how-to-apply|apply)(\/|$|-)/.test(p)) s += 1;
  if (/(course|programme|program|degree|master|bachelor)s?[-_/].*[a-z]{4,}.*[-_/]/.test(p) && s < 3) s -= 1; // a specific course page, not the general rules
  return Math.max(s, 0);
}

export async function checkPolicy(db: Db, w: any, text: string, llm: Llm | null, now: Date): Promise<"unchanged" | "skipped" | "changed"> {
  const hash = hashText(text);
  if (hash === w.content_hash) { await db.query(`update watch_pages set last_checked_at = $2, fail_count = 0, last_error = null where id = $1`, [w.id, now]); return "unchanged"; }
  if (!llm) throw new Error("GROQ_API_KEY is not set, so pages cannot be read");
  const uni = (await db.query(`select u.id from universities u join countries c on c.id = u.country_id where u.name = $1 and c.iso2 = $2`, [w.school, w.country_iso2])).rows[0];
  const stamp = `update watch_pages set content_hash = $2, last_checked_at = $3, extracted_at = $3, fail_count = 0, last_error = $4`;
  if (!uni) { await db.query(`${stamp}, status = 'paused' where id = $1`, [w.id, hash, now, "No matching school in the catalogue"]); return "skipped"; }
  if (text.length < 400) { await db.query(`${stamp}, status = 'paused' where id = $1`, [w.id, hash, now, "The page has almost no text, so it was not read"]); return "skipped"; }
  const ex = await extractPolicy(llm, { url: w.url, text, school: w.school });
  if (!ex.relevant) { await db.query(`${stamp}, status = 'paused' where id = $1`, [w.id, hash, now, "No university-wide admissions rules found on this page"]); return "skipped"; }
  await savePolicyPage(db, uni.id, w.id, w.url, { rules: ex.rules, intakes: ex.intakes, applicationFee: ex.applicationFee }, ex.confidence);
  await applySchoolPolicy(db, uni.id);
  await db.query(`${stamp} where id = $1`, [w.id, hash, now, null]);
  return "changed";
}
