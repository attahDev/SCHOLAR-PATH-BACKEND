import type { Db } from "../db.js";
import { assertAdmin, CatalogError } from "../catalog/common.js";

// Where a listing came from: a register import, the crawler, or typed in by hand.
export const FROM_STAGING = `left join lateral (select origin, external_ref, extraction_confidence from ingestion_staging x where x.opportunity_id = o.id order by x.id limit 1) s on true`;
export const SOURCE_SQL = `(case when s.external_ref like 'cricos:%' then 'cricos' when s.external_ref like 'scorecard:%' then 'scorecard' when s.external_ref like 'duo:%' then 'duo' when s.external_ref like 'mur:%' then 'mur' when s.external_ref like 'polon:%' then 'polon' when s.external_ref like 'monmaster:%' then 'monmaster' when s.external_ref like 'uk:%' then 'uk' when s.external_ref like 'susa:%' then 'susa' when s.external_ref like 'konfo:%' then 'konfo' when s.external_ref like 'wahl:%' then 'wahl' when s.external_ref like 'dbh:%' then 'dbh' when s.external_ref like 'studyintaiwan:%' then 'studyintaiwan' when s.external_ref like 'studyinkorea:%' then 'studyinkorea' when s.external_ref like 'capes:%' then 'capes' when s.external_ref like 'aikos:%' then 'aikos' when s.origin = 'scraper' then 'crawler' when s.origin is null then 'manual' else s.origin end)`;
export const SOURCE_LABEL: Record<string, string> = { cricos: "Australia register (CRICOS)", scorecard: "US College Scorecard", duo: "Netherlands register (DUO)", mur: "Italy register (MUR)", polon: "Poland register (POL-on)", monmaster: "France register (Mon Master)", uk: "UK (Discover Uni)", susa: "Sweden register (Susa-navet)", konfo: "Finland register (Studyinfo)", wahl: "Austria (studienwahl.at)", dbh: "Norway register (DBH)", studyintaiwan: "Study in Taiwan", studyinkorea: "Study in Korea", capes: "Brazil register (CAPES)", aikos: "Lithuania register", crawler: "Found by the crawler", manual: "Added by hand", import: "Imported file" };

// What a complete listing has. Each expression is true when the listing HAS the detail.
export const HAS: Record<string, string> = {
  requirements: `exists (select 1 from requirements r where r.opportunity_id = o.id)`,
  english: `exists (select 1 from requirements r where r.opportunity_id = o.id and r.kind in ('ielts_min','toefl_min','english_medium_accepted'))`,
  gpa: `exists (select 1 from requirements r where r.opportunity_id = o.id and r.kind in ('min_gpa','min_classification'))`,
  deadline: `exists (select 1 from deadlines d where d.opportunity_id = o.id and (d.closes_on is not null or d.rolling))`,
  tuition: `(coalesce(pd.tuition_amount, sd.amount) is not null)`,
  duration: `(pd.duration_months is not null)`,
  language: `(pd.language_of_instruction is not null)`,
  delivery: `(pd.delivery is not null)`,
  outline: `(coalesce(pd.outline, '') <> '')`,
  verified: `(o.verification_status = 'verified')`,
};
export const GAP_LABEL: Record<string, string> = {
  requirements: "No requirements", english: "No English requirement", gpa: "No grade requirement", deadline: "No deadline",
  tuition: "No fee or funding amount", duration: "No duration", language: "No language of teaching", delivery: "No study format",
  outline: "No programme outline", verified: "Not verified",
};
const SCHOLARSHIP_GAPS = ["requirements", "english", "gpa", "deadline", "tuition", "verified"];
export const GAP_KEYS = Object.keys(HAS);

export const JOINS = `join countries c on c.id = o.country_id left join universities u on u.id = o.university_id left join fields f on f.id = o.field_id
  left join program_details pd on pd.opportunity_id = o.id left join scholarship_details sd on sd.opportunity_id = o.id ${FROM_STAGING}`;
export const FLAG_COLUMNS = GAP_KEYS.map(k => `(${HAS[k]}) as has_${k}`).join(", ");

export const gapsOf = (row: any): string[] =>
  (row.type === "scholarship" ? SCHOLARSHIP_GAPS : GAP_KEYS).filter(k => !row[`has_${k}`]);

const LEVELS: Record<string, string> = { bachelor: "Bachelor's", master: "Master's", phd: "PhD", research: "Research", short_course: "Short course", other: "Other" };
export function tagsOf(row: any): Array<{ kind: string; label: string }> {
  const t: Array<{ kind: string; label: string }> = [];
  if (row.type) t.push({ kind: "type", label: row.type === "scholarship" ? "Scholarship" : "Programme" });
  if (row.degree_level) t.push({ kind: "level", label: LEVELS[row.degree_level] ?? row.degree_level });
  if (row.field) t.push({ kind: "field", label: row.field });
  if (row.iso2) t.push({ kind: "country", label: row.iso2 });
  if (row.source) t.push({ kind: "source", label: SOURCE_LABEL[row.source] ?? row.source });
  for (const g of gapsOf(row)) t.push({ kind: "gap", label: GAP_LABEL[g] });
  return t;
}

export interface DataFilter { status?: string; ver?: string; level?: string; q?: string; country?: string; source?: string; gap?: string }
export function oppWhere(f: DataFilter, withCountry = true): { sql: string; params: unknown[] } {
  const params: unknown[] = [];
  const p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const parts: string[] = [];
  if (f.status) parts.push(`o.status = ${p(f.status)}`);
  if (f.ver) parts.push(`o.verification_status = ${p(f.ver)}`);
  if (f.level) parts.push(`o.degree_level = ${p(f.level)}`);
  if (f.q?.trim()) { const q = p(f.q.trim()); parts.push(`(o.title ilike '%' || ${q} || '%' or u.name ilike '%' || ${q} || '%')`); }
  if (withCountry && f.country) parts.push(`c.iso2 = ${p(f.country)}`);
  if (f.source) parts.push(`${SOURCE_SQL} = ${p(f.source)}`);
  if (f.gap && HAS[f.gap]) parts.push(`not ${HAS[f.gap]}`); // the key is checked against the list, so it is never user SQL
  return { sql: parts.length ? parts.join(" and ") : "true", params };
}

const counts = (cols = GAP_KEYS) => cols.map(k => `count(*) filter (where ${HAS[k]})::int as ${k}`).join(", ");

export async function dataOverview(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  const live = `o.status = 'active'`;
  const bySource = (await db.query(`select ${SOURCE_SQL} as key, count(*)::int n, ${counts()} from opportunities o ${JOINS} where ${live} group by 1 order by n desc`)).rows
    .map((r: any) => ({ ...r, label: SOURCE_LABEL[r.key] ?? r.key }));
  const byCountry = (await db.query(`select c.iso2 as key, c.name as label, count(*)::int n, ${counts()} from opportunities o ${JOINS} where ${live} group by c.iso2, c.name order by n desc, c.name limit 40`)).rows;
  const total = (await db.query(`select count(*)::int n, ${counts()} from opportunities o ${JOINS} where ${live}`)).rows[0];
  const schools = (await db.query(
    `select count(*)::int n, count(*) filter (where website is not null)::int website, count(*) filter (where city is not null)::int city,
            count(*) filter (where admissions_url is not null)::int admissions_url, count(*) filter (where state is not null)::int state,
            count(*) filter (where ownership is not null)::int ownership, count(*) filter (where tier is not null)::int tier,
            count(*) filter (where exists (select 1 from opportunities o where o.university_id = universities.id and o.status = 'active'))::int with_live
       from universities`)).rows[0];
  const pages = (await db.query(`select kind, status, count(*)::int n from watch_pages group by kind, status order by kind, status`)).rows;
  const drafts = Number((await db.query(`select count(*)::int n from opportunities where status = 'draft'`)).rows[0].n);
  return { total, bySource, byCountry, schools, pages, drafts, gapLabels: GAP_LABEL };
}

export interface SchoolFilter { country?: string; q?: string; programmes?: string; limit?: number; offset?: number }
export async function listSchools(db: Db, adminId: string, f: SchoolFilter = {}) {
  await assertAdmin(db, adminId);
  const limit = Math.min(Math.max(Number(f.limit) || 50, 1), 100), offset = Math.max(Number(f.offset) || 0, 0);
  const params: unknown[] = [], p = (v: unknown) => { params.push(v); return `$${params.length}`; };
  const parts: string[] = [];
  if (f.country) parts.push(`c.iso2 = ${p(f.country)}`);
  if (f.q?.trim()) { const q = p(f.q.trim()); parts.push(`(u.name ilike '%' || ${q} || '%' or u.city ilike '%' || ${q} || '%')`); }
  const live = `exists (select 1 from opportunities x where x.university_id = u.id and x.status = 'active')`;
  if (f.programmes === "with") parts.push(live); else if (f.programmes === "none") parts.push(`not ${live}`);
  const where = parts.length ? parts.join(" and ") : "true";
  const rows = (await db.query(
    `select u.id, u.name, u.city, u.state, u.website, c.iso2, c.name as country,
            count(o.id) filter (where o.status = 'active')::int as live,
            count(o.id) filter (where o.status = 'active' and ${HAS.requirements})::int as with_requirements,
            count(o.id) filter (where o.status = 'active' and ${HAS.deadline})::int as with_deadline,
            (select count(*)::int from watch_pages w where w.school = u.name and w.country_iso2 = c.iso2) as pages
       from universities u join countries c on c.id = u.country_id
       left join opportunities o on o.university_id = u.id
       left join program_details pd on pd.opportunity_id = o.id left join scholarship_details sd on sd.opportunity_id = o.id
      where ${where} group by u.id, c.iso2, c.name order by live desc, u.name limit ${limit} offset ${offset}`, params)).rows;
  const total = Number((await db.query(`select count(*)::int n from universities u join countries c on c.id = u.country_id where ${where}`, params)).rows[0].n);
  return { schools: rows, total };
}

const SCHOOL_FACTS: Array<[string, string]> = [["website", "Website"], ["city", "City"], ["admissions_url", "Admissions page"], ["state", "State or region"], ["ownership", "Public or private"], ["tier", "Size or tier"], ["logo_url", "Logo"]];

export async function schoolBrief(db: Db, adminId: string, id: number) {
  await assertAdmin(db, adminId);
  const school = (await db.query(`select u.*, c.iso2, c.name as country from universities u join countries c on c.id = u.country_id where u.id = $1`, [id])).rows[0];
  if (!school) throw new CatalogError("NOT_FOUND", "School not found");
  const rows = (await db.query(
    `select o.id, o.title, o.type, o.degree_level, o.status, o.verification_status, c.iso2, f.name as field, ${SOURCE_SQL} as source, ${FLAG_COLUMNS}
       from opportunities o ${JOINS} where o.university_id = $1 order by o.degree_level, f.name, o.title limit 500`, [id])).rows;
  const programmes = rows.map((r: any) => ({ id: r.id, title: r.title, type: r.type, degreeLevel: r.degree_level, status: r.status, field: r.field, source: r.source, gaps: gapsOf(r), tags: tagsOf(r) }));
  const pages = (await db.query(
    `select id, url, kind, status, last_checked_at, extracted_at, fail_count, last_error from watch_pages where school = $1 and country_iso2 = $2 order by kind, url limit 100`, [school.name, school.iso2])).rows;
  const missingFacts = SCHOOL_FACTS.filter(([k]) => school[k] == null || school[k] === "").map(([, label]) => label);
  return { school, programmes, pages, missingFacts, live: programmes.filter((p: any) => p.status === "active").length };
}

export async function listingBrief(db: Db, adminId: string, id: number) {
  await assertAdmin(db, adminId);
  const row = (await db.query(
    `select o.*, c.name as country, c.iso2, f.name as field, u.name as university, u.city as university_city, ${SOURCE_SQL} as source, ${FLAG_COLUMNS}
       from opportunities o ${JOINS} where o.id = $1`, [id])).rows[0];
  if (!row) throw new CatalogError("NOT_FOUND", "Listing not found");
  const one = async (sql: string) => (await db.query(sql, [id])).rows[0] ?? null;
  const program = await one(`select * from program_details where opportunity_id = $1`);
  const scholarship = await one(`select * from scholarship_details where opportunity_id = $1`);
  const requirements = (await db.query(`select id, kind, operator, value, strictness, original_text from requirements where opportunity_id = $1 order by id`, [id])).rows;
  const deadlines = (await db.query(`select id, type, opens_on, closes_on, intake, round, rolling, note from deadlines where opportunity_id = $1 order by closes_on nulls last, id`, [id])).rows;
  const source = row.source_id ? (await db.query(`select id, url, source_type, tier, domain, last_checked_at, status from sources where id = $1`, [row.source_id])).rows[0] ?? null : null;
  const provenance = (await db.query(
    `select origin, external_ref, source_url, status, extraction_confidence::float8 as confidence, validation_errors, raw_payload->'uncertain' as uncertain, raw_payload->'warnings' as warnings, created_at
       from ingestion_staging where opportunity_id = $1 order by id`, [id])).rows;
  const dIds = deadlines.map((d: any) => d.id), rIds = requirements.map((r: any) => r.id);
  const verification = (await db.query(
    `select entity_type, entity_id, field_name, status, note from current_verification
      where (entity_type = 'opportunity' and entity_id = $1) or (entity_type = 'deadline' and entity_id = any($2::bigint[])) or (entity_type = 'requirement' and entity_id = any($3::bigint[]))`, [id, dIds, rIds])).rows;
  const { description, ...rest } = row;
  const flat: any = Object.fromEntries(Object.entries(rest).filter(([k]) => !k.startsWith("has_")));
  return { listing: { ...flat, description }, program, scholarship, requirements, deadlines, source, provenance, verification, gaps: gapsOf(row), tags: tagsOf(row), sourceLabel: SOURCE_LABEL[row.source] ?? row.source };
}
