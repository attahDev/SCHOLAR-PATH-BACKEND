import { keepText } from "../catalog/details.js";
import type { Db } from "../db.js";
import type { Llm } from "../ai/types.js";
import { enqueue } from "../jobs.js";
import { stageRecord } from "../catalog/staging.js";
import { refreshStatus } from "../catalog/verification.js";
import { assertAdmin, audit, CatalogError } from "../catalog/common.js";
import { FetchError, politeGet, htmlToText, pageLinks, sitemapLinks, hashText, pageLogo, type Page } from "./fetch.js";
import { extractRecord, notProgrammeReason } from "./extract.js";
import { usageToday } from "../ai/usage.js";
import { aiProvider } from "../ai/llm.js";
import { registerStatus } from "./registers/run.js";

export const JUNK = /(^|\/)(news|newsroom|blog|events?|press|media|careers?|jobs|alumni|donat\w*|shop|login|contact|privacy|cookies?|gallery|photos?|videos?|calendar|staff|people|stories|tenders?)(\/|$|-)|televis/i;
import { autoConfig } from "./config.js";

export interface Deps { llm: Llm | null; get?: (url: string) => Promise<Page>; now?: Date }
export interface NewPage { url: string; kind?: string; school?: string; countryIso2?: string; sourceType?: string; pathFilter?: string }
export type Outcome = "unchanged" | "staged" | "changed" | "discovered" | "skipped" | "failed";

const KINDS = ["programme", "index", "sitemap"];
const SOURCE_TYPES = ["university", "government", "scholarship_org", "admissions_portal", "intl_student_portal", "third_party"];
const MAX_KIDS = 300;
const EXTRACT_GAP_DAYS = 3;

export async function addPages(db: Db, adminId: string, pages: NewPage[]): Promise<Array<{ url: string; id: number | null; error?: string }>> {
  await assertAdmin(db, adminId);
  const out: Array<{ url: string; id: number | null; error?: string }> = [];
  for (const p of pages.slice(0, 200)) {
    const kind = p.kind ?? "programme", type = p.sourceType ?? "university";
    let url: string;
    try { const u = new URL(p.url); if (!/^https?:$/.test(u.protocol)) throw 0; u.hash = ""; url = u.toString(); }
    catch { out.push({ url: String(p.url), id: null, error: "Not a valid http(s) link" }); continue; }
    if (!KINDS.includes(kind)) { out.push({ url, id: null, error: "kind must be programme, index or sitemap" }); continue; }
    if (!SOURCE_TYPES.includes(type)) { out.push({ url, id: null, error: "Unknown sourceType" }); continue; }
    if (p.countryIso2 && !(await db.query(`select 1 from countries where iso2 = $1`, [p.countryIso2])).rows.length) { out.push({ url, id: null, error: `Unknown country ${p.countryIso2}` }); continue; }
    const r = await db.query(
      `insert into watch_pages (url, kind, school, country_iso2, source_type, path_filter) values ($1,$2,$3,$4,$5,$6)
       on conflict (url) do nothing returning id`, [url, kind, p.school ?? null, p.countryIso2 ?? null, type, p.pathFilter ?? null]);
    out.push(r.rows[0] ? { url, id: r.rows[0].id } : { url, id: null, error: "Already watched" });
  }
  await audit(db, adminId, "watch_pages", "bulk", { added: out.filter(o => o.id).length });
  return out;
}

async function demand(db: Db): Promise<{ countries: string[]; pattern: string | null }> {
  const countries = (await db.query(
    `select distinct c.iso2 from pref_locations l join countries c on c.id = l.country_id join users u on u.id = l.user_id
      where l.role <> 'excluded' and u.deleted_at is null`)).rows.map((r: any) => r.iso2);
  const fields = (await db.query(
    `select f.slug from fields f where coalesce(f.parent_id, f.id) in (
       select coalesce(a.parent_id, a.id) from fields a join (
         select user_id, field_id from pref_fields where role <> 'excluded'
         union select user_id, field_id from education_records where field_id is not null) x on x.field_id = a.id
       join users u on u.id = x.user_id where u.deleted_at is null)`)).rows.map((r: any) => r.slug);
  return { countries, pattern: fields.length ? fields.join("|").replace(/-/g, "[-_]?") : null };
}

export async function queueDue(db: Db, now = new Date(), limit = 100, lane: "all" | "discover" | "read" = "all"): Promise<number> {
  const days = autoConfig.pagesEveryDays;
  const { countries, pattern } = await demand(db);
  const rows = (await db.query(
    `select x.id from (
       select w.id, w.last_checked_at, w.country_iso2, w.kind, w.url,
              (row_number() over (partition by w.country_iso2, w.school order by w.id) - 1) / (case when w.school is null then 20 else 1 end) + 1 page_no,
              case when w.school is null then 0 else dense_rank() over (partition by w.country_iso2 order by coalesce(w.tier, 2), w.school) end school_rank
         from watch_pages w
        where w.status = 'active'
          and ($4::text = 'all' or ($4::text = 'discover') = (w.kind <> 'programme'))
          and (w.last_checked_at is null or w.last_checked_at < $1::timestamptz - make_interval(days => $3::int))
          and not exists (select 1 from jobs j where j.queue = 'ingest' and j.type = 'check_page' and j.status in ('queued','running') and j.payload->>'pageId' = w.id::text)
     ) x
     order by coalesce(x.country_iso2 = any($5::text[]), false),
       coalesce(x.kind = 'programme' and x.last_checked_at is null and x.country_iso2 = any($7::text[]), false) desc,
       coalesce(x.kind = 'programme' and x.last_checked_at is null and x.url ~* $8::text, false) desc,
       coalesce(x.country_iso2 = any($6::text[]), false) desc, x.last_checked_at nulls first, x.page_no, x.school_rank, x.country_iso2, x.id limit $2`, [now.toISOString(), limit, days, lane, autoConfig.slowCountries, autoConfig.firstCountries, countries, pattern])).rows;
  for (const r of rows) await enqueue(db, "ingest", "check_page", { pageId: r.id });
  return rows.length;
}

export async function queuePage(db: Db, adminId: string, id: number): Promise<void> {
  await assertAdmin(db, adminId);
  const w = (await db.query(`update watch_pages set status = 'active', fail_count = 0 where id = $1 returning id`, [id])).rows[0];
  if (!w) throw new CatalogError("NOT_FOUND", "Watched page not found");
  await enqueue(db, "ingest", "check_page", { pageId: id });
}

async function markFailure(db: Db, id: number, e: FetchError, now: Date): Promise<void> {
  const status = e.code === "ROBOTS" || e.code === "BLOCKED" ? "blocked" : e.status === 404 || e.status === 410 ? "failing" : null;
  await db.query(
    `update watch_pages set last_checked_at = $2, last_error = $3, fail_count = fail_count + 1,
       status = case when $4::text is not null then $4 when fail_count + 1 >= 4 then 'failing' else status end where id = $1`,
    [id, now, e.message, status]);
}

async function liveOpportunity(db: Db, url: string): Promise<number | null> {
  const r = await db.query(
    `select o.id from opportunities o join sources s on s.id = o.source_id where s.url = $1 and o.status <> 'archived' order by o.id limit 1`, [url]);
  return r.rows[0]?.id ?? null;
}

const SKIP = /(^|\.)(facebook|twitter|x|instagram|youtube|linkedin|tiktok|google|googletagmanager|dreamapply|hogeronderwijsregister)\.(com|be|ee)$/i;

export function outbound(url: string, list: string): boolean {
  try {
    const x = new URL(url);
    return /^https?:$/.test(x.protocol) && x.host !== new URL(list).host && !SKIP.test(x.hostname)
      && !/^\/([a-z]{2}\/?)?$/i.test(x.pathname) && !/^\/ask\/?$/i.test(x.pathname)
      && !JUNK.test(x.pathname) && !/\.(pdf|jpe?g|png|gif|zip|docx?)$/i.test(x.pathname);
  } catch { return false; }
}

async function discover(db: Db, w: any, page: Page, now: Date): Promise<number> {
  let urls: string[];
  const host = new URL(w.url).host;
  if (w.kind === "sitemap") {
    const first = sitemapLinks(page.body);
    urls = first.pages;
    for (const sm of first.sitemaps.slice(0, 5)) {
      try { urls.push(...sitemapLinks((await politeGet(sm)).body).pages); } catch {}
    }
  } else urls = pageLinks(page.body, page.url);
  const out = w.path_filter === "@out";
  const keep = urls.filter(u => {
    if (out) return outbound(u, w.url);
    try { const x = new URL(u); return x.host === host && u !== w.url && (!w.path_filter || w.path_filter.split("|").some((f: string) => x.pathname.toLowerCase().includes(f.toLowerCase()))) && !JUNK.test(x.pathname) && !/\.(pdf|jpe?g|png|gif|zip|docx?)$/i.test(x.pathname); }
    catch { return false; }
  }).slice(0, MAX_KIDS);
  let added = 0;
  for (const u of keep) {
    const r = await db.query(
      `insert into watch_pages (url, kind, school, country_iso2, source_type, state, tier) values ($1,'programme',$2,$3,$4,$5,$6) on conflict (url) do nothing returning id`,
      [u, w.school, w.country_iso2, out ? "university" : w.source_type, w.state, w.tier]);
    if (r.rows[0]) added++;
  }
  return added;
}

async function currentView(db: Db, oppId: number) {
  const deadlines = (await db.query(`select id, closes_on::text d from deadlines where opportunity_id = $1 and closes_on is not null order by closes_on`, [oppId])).rows;
  const t = (await db.query(`select tuition_amount::float8 a, tuition_currency c, tuition_period p from program_details where opportunity_id = $1 and tuition_amount is not null`, [oppId])).rows[0];
  const f = (await db.query(`select amount::float8 a, currency c, amount_period p from scholarship_details where opportunity_id = $1 and amount is not null`, [oppId])).rows[0];
  const reqs = (await db.query(`select id, kind, operator, value from requirements where opportunity_id = $1 order by id`, [oppId])).rows;
  const prog = (await db.query(`select duration_months d, language_of_instruction l from program_details where opportunity_id = $1`, [oppId])).rows[0];
  return { deadlines, tuition: t, funding: f, reqs, prog };
}

const flat = (v: any): any => Array.isArray(v) ? v.map(flat) : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map(k => [k, flat(v[k])])) : v;
const rkey = (r: any) => `${r.kind}|${r.operator ?? (r.kind === "eligible_nationalities" ? "in" : ">=")}|${JSON.stringify(flat(r.value))}`;
const norm = (s: unknown) => String(s ?? "").trim().toLowerCase();

const same = (a: any, b: any) => Number(a.a) === Number(b.a) && a.c === b.c && a.p === b.p;

export async function diffAgainst(db: Db, oppId: number, rec: any) {
  const cur = await currentView(db, oppId);
  const diff: Array<{ field: string; before: unknown; after: unknown }> = [];
  const after = (rec.deadlines ?? []).map((d: any) => d.closesOn).filter(Boolean).sort();
  const before = cur.deadlines.map((d: any) => d.d);
  if (after.length && JSON.stringify(after) !== JSON.stringify(before)) diff.push({ field: "deadline", before, after });
  const pt = rec.program;
  if (pt?.tuitionAmount != null && cur.tuition) {
    const n = { a: pt.tuitionAmount, c: pt.tuitionCurrency, p: pt.tuitionPeriod };
    if (!same(cur.tuition, n)) diff.push({ field: "tuition", before: cur.tuition, after: n });
  }
  const sc = rec.scholarship;
  if (sc?.amount != null && cur.funding) {
    const n = { a: sc.amount, c: sc.currency, p: sc.amountPeriod };
    if (!same(cur.funding, n)) diff.push({ field: "funding", before: cur.funding, after: n });
  }
  const reqs = Array.isArray(rec.requirements) ? rec.requirements.filter((r: any) => r && r.kind && r.value && typeof r.value === "object" && Object.keys(r.value).length) : [];
  if (reqs.length) {
    const have = new Map<string, any>(cur.reqs.map((r: any) => [rkey(r), r]));
    const want = new Map<string, any>(reqs.map((r: any) => [rkey(r), r]));
    const gone = [...have.keys()].filter(k => !want.has(k));
    const fresh = [...want.keys()].filter(k => !have.has(k));
    if (gone.length || fresh.length) diff.push({ field: "requirements", before: gone.map(k => ({ kind: have.get(k).kind, value: have.get(k).value })), after: fresh.map(k => ({ kind: want.get(k).kind, value: want.get(k).value })) });
  }
  if (pt?.durationMonths != null && cur.prog?.d != null && Number(pt.durationMonths) !== Number(cur.prog.d)) diff.push({ field: "duration", before: cur.prog.d, after: pt.durationMonths });
  if (pt?.language && cur.prog?.l && norm(pt.language) !== norm(cur.prog.l)) diff.push({ field: "language", before: cur.prog.l, after: pt.language });
  return { diff, cur };
}

async function recordChange(db: Db, oppId: number, pageId: number, diff: unknown[], cur: any, note: string): Promise<void> {
  const open = (await db.query(`select id from source_changes where opportunity_id = $1 and status = 'open' limit 1`, [oppId])).rows[0];
  if (open) await db.query(`update source_changes set diff = $2, page_id = $3, created_at = now() where id = $1`, [open.id, JSON.stringify(diff), pageId]);
  else await db.query(`insert into source_changes (opportunity_id, page_id, diff) values ($1,$2,$3)`, [oppId, pageId, JSON.stringify(diff)]);
  const fields = new Set((diff as any[]).map(d => d.field));
  const mark = (type: string, id: number, field: string) => db.query(
    `insert into verification_records (entity_type, entity_id, field_name, status, note) values ($1,$2,$3,'needs_verification',$4)`, [type, id, field, note]);
  if (fields.has("deadline")) for (const d of cur.deadlines) await mark("deadline", d.id, "closes_on");
  if (fields.has("tuition")) await mark("opportunity", oppId, "tuition");
  if (fields.has("funding")) await mark("opportunity", oppId, "funding");
  if (fields.has("page")) await mark("opportunity", oppId, "page");
  if (fields.has("requirements")) {
    const hit = new Set((diff as any[]).filter(d => d.field === "requirements").flatMap(d => (d.before as any[]).map(b => b.kind)));
    for (const r of cur.reqs ?? []) if (hit.has(r.kind) || !hit.size) await mark("requirement", r.id, "value");
  }
  if (fields.has("duration")) await mark("opportunity", oppId, "duration");
  if (fields.has("language")) await mark("opportunity", oppId, "language");
  await refreshStatus(db, oppId);
}

export async function checkPage(db: Db, id: number, deps: Deps): Promise<Outcome> {
  const now = deps.now ?? new Date();
  const w = (await db.query(`select * from watch_pages where id = $1`, [id])).rows[0];
  if (!w || w.status !== "active") return "skipped";
  const get = deps.get ?? politeGet;

  let page: Page;
  try { page = await get(w.url); }
  catch (e: any) {
    if (!(e instanceof FetchError)) throw e;
    await markFailure(db, id, e, now);
    if (e.status === 404 || e.status === 410) {
      const opp = await liveOpportunity(db, w.url);
      if (opp) {
        await db.query(`update sources set status = 'broken' where url = $1`, [w.url]);
        await recordChange(db, opp, id, [{ field: "page", before: "live", after: `gone (HTTP ${e.status})` }], {}, "The source page is gone");
      }
    }
    return "failed";
  }

  if (w.kind !== "programme") {
    const added = await discover(db, w, page, now);
    await db.query(`update watch_pages set last_checked_at = $2, fail_count = 0, last_error = null where id = $1`, [id, now]);
    return added ? "discovered" : "unchanged";
  }

  await keepText(db, w.url, page.body, now);
  const text = htmlToText(page.body);
  const hash = hashText(text);
  if (hash === w.content_hash) {
    await db.query(`update watch_pages set last_checked_at = $2, fail_count = 0, last_error = null where id = $1`, [id, now]);
    return "unchanged";
  }
  if (w.extracted_at && now.getTime() - new Date(w.extracted_at).getTime() < EXTRACT_GAP_DAYS * 864e5) {
    await db.query(`update watch_pages set last_checked_at = $2 where id = $1`, [id, now]);
    return "skipped";
  }
  if (!deps.llm) throw new Error("GROQ_API_KEY is not set, so pages cannot be read");
  const skip = notProgrammeReason(text);
  if (skip) {
    await db.query(`update watch_pages set content_hash = $2, last_checked_at = $3, extracted_at = $3, fail_count = 0, last_error = $4, status = 'paused' where id = $1`, [id, hash, now, skip]);
    return "skipped";
  }

  const fields = (await db.query(`select slug from fields order by slug`)).rows.map((r: any) => r.slug);
  const ex = await extractRecord(deps.llm, { url: w.url, text, school: w.school, countryIso2: w.country_iso2, sourceType: w.source_type, logo: pageLogo(page.body, page.url) }, fields);
  const stamp = `update watch_pages set content_hash = $2, last_checked_at = $3, extracted_at = $3, fail_count = 0, last_error = $4`;

  if (!ex.relevant) {
    await db.query(`${stamp}, status = 'paused' where id = $1`, [id, hash, now, "Not a single programme or scholarship page"]);
    return "skipped";
  }

  const opp = await liveOpportunity(db, w.url);
  if (opp) {
    const { diff, cur } = await diffAgainst(db, opp, ex.record);
    await db.query(`${stamp} where id = $1`, [id, hash, now, null]);
    if (!diff.length) return "unchanged";
    await recordChange(db, opp, id, diff, cur, "The school page now says something different");
    return "changed";
  }

  await db.query(`delete from ingestion_staging where origin = 'scraper' and status = 'pending' and source_url = $1`, [w.url]);
  await stageRecord(db, { origin: "scraper", extracted: ex.record, raw: { url: w.url, fetchedAt: now.toISOString(), warnings: ex.warnings, uncertain: ex.uncertain ?? [], baseConfidence: ex.baseConfidence ?? null, text: text.slice(0, 8000) }, confidence: ex.confidence });
  await db.query(`${stamp} where id = $1`, [id, hash, now, null]);
  return "staged";
}

export async function openChanges(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  return (await db.query(
    `select c.id, c.opportunity_id, o.title, c.diff, c.created_at, w.url
       from source_changes c join opportunities o on o.id = c.opportunity_id left join watch_pages w on w.id = c.page_id
      where c.status = 'open' order by c.created_at desc limit 200`)).rows;
}

export async function resolveChange(db: Db, adminId: string, id: number, status: "dismissed" | "done", note?: string): Promise<void> {
  await assertAdmin(db, adminId);
  const r = await db.query(`update source_changes set status = $2, resolved_by = $3, resolved_at = now(), note = $4 where id = $1 and status = 'open' returning id`, [id, status, adminId, note ?? null]);
  if (!r.rows[0]) throw new CatalogError("NOT_FOUND", "Open change not found");
  await audit(db, adminId, "source_change", id, { status, note });
}

export async function listPages(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  const pages = (await db.query(`select id, url, kind, school, country_iso2, status, last_checked_at, last_error, fail_count from watch_pages order by id desc limit 500`)).rows;
  const counts = (await db.query(`select status, count(*)::int n from watch_pages group by status`)).rows;
  return { pages, counts };
}

export async function coverage(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  const countries = (await db.query(
    `select c.iso2, c.name, count(distinct w.school)::int schools, count(w.id) filter (where w.kind = 'programme')::int pages,
            (select count(*)::int from opportunities o where o.country_id = c.id and o.status = 'active') live
       from countries c left join watch_pages w on w.country_iso2 = c.iso2
      group by c.id order by schools, c.name`)).rows;
  return { countries };
}

export async function crawlerStatus(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  const one = async (sql: string) => (await db.query(sql)).rows;
  return {
    aiConfigured: aiProvider() !== null,
    aiProvider: aiProvider(),
    lastRound: (await one(`select value from app_flags where key = 'auto_last_round'`))[0]?.value ?? null,
    roundStartedAt: (await one(`select value from app_flags where key = 'auto_round_started'`))[0]?.value?.at ?? null,
    serverUpSince: new Date(Date.now() - process.uptime() * 1000).toISOString(),
    seedApplied: (await one(`select value from app_flags where key = 'auto_seed_version'`))[0]?.value ?? null,
    seedProgress: seedProgress((await one(`select value from app_flags where key = 'auto_seed_progress'`))[0]?.value ?? null),
    pages: await one(`select kind, count(*)::int total, count(last_checked_at)::int checked, count(last_error)::int with_errors from watch_pages group by kind order by kind`),
    matchingWaiting: Number((await db.query(`select count(*)::int n from jobs where queue = 'decision' and status in ('queued','running')`)).rows[0].n),
    jobs: await one(`select status, count(*)::int n from jobs where queue = 'ingest' and type = 'check_page' group by status order by status`),
    recentErrors: await one(`select url, last_error from watch_pages where last_error is not null order by last_checked_at desc nulls last limit 5`),
    pendingReview: (await one(`select count(*)::int n from ingestion_staging where status = 'pending'`))[0].n,
    registers: await registerStatus(db),
    aiToday: await usageToday(db),
    aiPerDay: autoConfig.aiPerDay,
    liveListings: (await one(`select count(*)::int n from opportunities where status = 'active'`))[0].n,
  };
}

function seedProgress(p: any) {
  if (!p) return null;
  const done = (p.done ?? []).length;
  const left = Math.max(0, (p.total ?? 0) - done);
  const mins = p.completedAt || !done ? null : Math.ceil((Date.now() - p.startedAt) / 6e4 / done * left);
  return { countriesDone: done, countriesTotal: p.total ?? 0, finished: !!p.completedAt, startedAt: new Date(p.startedAt).toISOString(), minutesLeft: mins };
}
