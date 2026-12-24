import type { Db } from "../db.js";
import { audit, assertAdmin, CatalogError } from "./common.js";
import { queueOpportunity } from "../jobs.js";

export type Level = "all" | "bachelor" | "master" | "phd";
export interface Rule { level: Level; kind: "ielts_min" | "toefl_min" | "min_gpa" | "required_document"; value: any; confidence: number; url: string }
export interface Policy { rules: Rule[]; intakes: string[]; fee: { amount: number; currency: string } | null; pages: number }

const ENGLISH = ["ielts_min", "toefl_min"];
const LEVEL_OF: Record<string, Level> = { bachelor: "bachelor", master: "master", phd: "phd" };

export async function savePolicyPage(db: Db, universityId: number, watchPageId: number | null, url: string, extracted: any, confidence: number): Promise<void> {
  await db.query(
    `insert into school_policy_pages (university_id, watch_page_id, url, extracted, confidence, extracted_at) values ($1,$2,$3,$4::jsonb,$5,now())
     on conflict (url) do update set university_id = excluded.university_id, watch_page_id = excluded.watch_page_id, extracted = excluded.extracted, confidence = excluded.confidence, extracted_at = now()`,
    [universityId, watchPageId, url, JSON.stringify(extracted), confidence]);
}

// One rule per (level, kind): the most confident page wins, the newest on a tie. Documents are all kept.
export async function mergedPolicy(db: Db, universityId: number): Promise<Policy> {
  const pages = (await db.query(`select url, extracted, confidence::float8 as c, extracted_at from school_policy_pages where university_id = $1 order by extracted_at`, [universityId])).rows;
  const best = new Map<string, Rule>();
  const intakes = new Set<string>();
  let fee: Policy["fee"] = null, feeC = -1;
  for (const p of pages) {
    for (const r of p.extracted.rules ?? []) {
      const key = r.kind === "required_document" ? `${r.level}|doc|${String(r.value.doc).toLowerCase()}` : `${r.level}|${r.kind}`;
      const cur = best.get(key);
      if (!cur || p.c >= cur.confidence) best.set(key, { level: r.level, kind: r.kind, value: r.value, confidence: p.c, url: p.url });
    }
    for (const i of p.extracted.intakes ?? []) intakes.add(i);
    if (p.extracted.applicationFee && p.c >= feeC) { fee = p.extracted.applicationFee; feeC = p.c; }
  }
  return { rules: [...best.values()], intakes: [...intakes], fee, pages: pages.length };
}

const strictnessFor = (r: Rule) => (ENGLISH.includes(r.kind) && r.confidence >= 0.6 ? "hard" : "soft"); // grades vary too much between programmes to be a hard rule
const describe = (r: Rule) =>
  r.kind === "ielts_min" ? `IELTS ${r.value.overall}` : r.kind === "toefl_min" ? `TOEFL iBT ${r.value.overall}`
  : r.kind === "min_gpa" ? `minimum grade average ${r.value.value} out of ${r.value.scale}` : `document: ${r.value.doc}`;

interface Opp { id: number; university_id: number; degree_level: string | null }

async function applyToOpp(db: Db, policy: Policy, o: Opp): Promise<{ inserted: number; removed: number }> {
  const removed = (await db.query(`delete from requirements where opportunity_id = $1 and inherited_from_school = $2 returning id`, [o.id, o.university_id])).rows.length;
  if (!policy.rules.length) return { inserted: 0, removed };
  const own = new Set((await db.query(`select kind from requirements where opportunity_id = $1 and inherited_from_school is null`, [o.id])).rows.map((r: any) => r.kind));
  const ownEnglish = ENGLISH.some(k => own.has(k));
  const lvl = LEVEL_OF[o.degree_level ?? ""];
  const applicable = policy.rules.filter(r => r.level === "all" || r.level === lvl);
  // a rule written for this level beats a general one of the same kind
  const chosen = applicable.filter(r => r.kind === "required_document" || r.level !== "all" || !applicable.some(x => x.kind === r.kind && x.level === lvl));
  let inserted = 0;
  const seenDocs = new Set<string>();
  for (const r of chosen) {
    if (ENGLISH.includes(r.kind) && ownEnglish) continue;
    if (!ENGLISH.includes(r.kind) && own.has(r.kind)) continue;
    if (r.kind === "required_document") { const k = String(r.value.doc).toLowerCase(); if (seenDocs.has(k)) continue; seenDocs.add(k); }
    await db.query(
      `insert into requirements (opportunity_id, kind, operator, value, strictness, original_text, inherited_from_school) values ($1,$2,'>=',$3::jsonb,$4,$5,$6)`,
      [o.id, r.kind, JSON.stringify(r.value), strictnessFor(r), `School-wide policy: ${describe(r)}`, o.university_id]);
    inserted++;
  }
  return { inserted, removed };
}

// Share a school's rules with all of its programmes, then ask the matching engine to look again at those that changed.
export async function applySchoolPolicy(db: Db, universityId: number): Promise<{ programmes: number; inserted: number; removed: number }> {
  const policy = await mergedPolicy(db, universityId);
  const opps = (await db.query(`select id, university_id, degree_level from opportunities where university_id = $1 and type = 'program' and status in ('draft','active','expired')`, [universityId])).rows as Opp[];
  let inserted = 0, removed = 0;
  for (const o of opps) {
    const r = await applyToOpp(db, policy, o);
    inserted += r.inserted; removed += r.removed;
    if (r.inserted || r.removed) await queueOpportunity(db, o.id).catch(() => {});
  }
  return { programmes: opps.length, inserted, removed };
}

// A programme published after its school was read picks up the school's rules straight away.
export async function inheritForOpportunity(db: Db, oppId: number): Promise<number> {
  const o = (await db.query(`select id, university_id, degree_level, type from opportunities where id = $1`, [oppId])).rows[0];
  if (!o || o.type !== "program" || !o.university_id) return 0;
  const policy = await mergedPolicy(db, o.university_id);
  if (!policy.rules.length) return 0;
  return (await applyToOpp(db, policy, o)).inserted;
}

export async function policySummary(db: Db, universityId: number) {
  const policy = await mergedPolicy(db, universityId);
  const pages = (await db.query(`select url, confidence::float8 as confidence, extracted_at from school_policy_pages where university_id = $1 order by extracted_at desc`, [universityId])).rows;
  const applied = (await db.query(`select count(*)::int n, count(distinct opportunity_id)::int programmes from requirements where inherited_from_school = $1`, [universityId])).rows[0];
  return { ...policy, pages, appliedRules: applied.n, appliedProgrammes: applied.programmes };
}

// Admin: point a school at its admissions or English-requirements page.
export async function addPolicyPage(db: Db, adminId: string, universityId: number, url: string): Promise<{ id: number }> {
  await assertAdmin(db, adminId);
  let u: URL; try { u = new URL(url); } catch { throw new CatalogError("INVALID", "That is not a web address"); }
  if (!/^https?:$/.test(u.protocol)) throw new CatalogError("INVALID", "The address must start with http or https");
  const s = (await db.query(`select u.id, u.name, c.iso2 from universities u join countries c on c.id = u.country_id where u.id = $1`, [universityId])).rows[0];
  if (!s) throw new CatalogError("NOT_FOUND", "School not found");
  const row = (await db.query(
    `insert into watch_pages (url, kind, school, country_iso2, source_type) values ($1,'policy',$2,$3,'university')
     on conflict (url) do update set kind = 'policy', school = excluded.school, country_iso2 = excluded.country_iso2, status = 'active', fail_count = 0, last_error = null, last_checked_at = null, content_hash = null, extracted_at = null
     returning id`, [u.href, s.name, s.iso2])).rows[0];
  await db.query(`update universities set admissions_url = coalesce(admissions_url, $2) where id = $1`, [universityId, u.href]);
  const { enqueue } = await import("../jobs.js");
  await enqueue(db, "ingest", "check_page", { pageId: row.id });
  await audit(db, adminId, "university", universityId, { policy_page_added: u.href });
  return { id: row.id };
}

export async function reapplyPolicy(db: Db, adminId: string, universityId: number) {
  await assertAdmin(db, adminId);
  return applySchoolPolicy(db, universityId);
}
