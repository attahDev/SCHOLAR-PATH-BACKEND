import type { Db } from "../db.js";
import { publishStaged, rejectStaged } from "../catalog/staging.js";
import { activate } from "../catalog/lifecycle.js";
import { CatalogError } from "../catalog/common.js";
import { queueDue } from "./watch.js";
import { refreshStatus } from "../catalog/verification.js";
import { aiLeft, countCalls, paced } from "../ai/usage.js";
import { translateTitles } from "../catalog/translate.js";
import { sweep } from "../catalog/details.js";
import { runRegisters } from "./registers/run.js";
import { autoConfig } from "./config.js";
import type { Llm } from "../ai/types.js";

const LIST = "https://raw.githubusercontent.com/Hipo/university-domains-list/master/world_universities_and_domains.json";
const FILTER = "master|program|course|degree|scholar|study|admission";
const TRUSTED = ["university", "government"];

export async function systemId(db: Db): Promise<string> {
  const r = await db.query(`select id from users where email = 'system@scholarpath.internal'`);
  if (r.rows[0]) return r.rows[0].id;
  return (await db.query(`insert into users (email, role) values ('system@scholarpath.internal','admin') returning id`)).rows[0].id;
}

const getJson = async (url: string) => {
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`HTTP ${r.status} from ${url}`);
  return r.json();
};

export async function targetCountries(db: Db): Promise<string[]> {
  const skip = new Set(autoConfig.excludeCountries.map(c => c.toUpperCase()));
  return (await db.query(`select iso2 from countries order by iso2`)).rows.map((r: any) => r.iso2 as string).filter(c => !skip.has(c));
}

interface Cand { u: any; origin: string; map: string; state: string | null; tier: number | null }

const LABEL = `You label higher education institutions. For each numbered name, give the first-level region (state, province or similar) where its main campus is, and a tier. Reply with JSON only: an array of {"i": number, "state": string or null, "tier": 1, 2, 3 or null}.
- state: the official name of the region. Use null if you are not sure.
- tier 1: nationally leading, widely known universities. tier 2: established universities and colleges. tier 3: small, new or specialised institutions. Use null if you are not sure.
Never guess.`;

export async function labelSchools(llm: Llm, country: string, names: string[]): Promise<Map<number, { state: string | null; tier: number | null }>> {
  const out = new Map<number, { state: string | null; tier: number | null }>();
  for (let from = 0; from < names.length && from < 360; from += 120) {
    const chunk = names.slice(from, from + 120);
    try {
      const raw = await llm.gen(LABEL, `Country: ${country}\n${chunk.map((n, i) => `${i}. ${n}`).join("\n")}`, true, 8192);
      const parsed = JSON.parse(raw.replace(/^```(?:json)?\s*|\s*```$/g, "").trim());
      const arr = Array.isArray(parsed) ? parsed : Object.values(parsed ?? {}).find(Array.isArray) ?? [];
      for (const x of Array.isArray(arr) ? arr : []) {
        const i = Number(x?.i);
        if (!Number.isInteger(i) || i < 0 || i >= chunk.length) continue;
        out.set(from + i, { state: typeof x.state === "string" && x.state.trim() ? x.state.trim().slice(0, 80) : null, tier: [1, 2, 3].includes(Number(x.tier)) ? Number(x.tier) : null });
      }
    } catch (e: any) { console.error(`Labelling schools in ${country} failed:`, e?.message); }
  }
  return out;
}

export function pickSchools(c: Cand[], per: number): Cand[] {
  const out: Cand[] = [];
  for (const t of [1, 2, 3]) {
    const group = c.filter(x => (x.tier ?? 2) === t).sort((a, b) => String(a.u.name).localeCompare(String(b.u.name)));
    const queues = new Map<string, Cand[]>();
    for (const x of group) { const k = x.state ?? ""; queues.set(k, [...(queues.get(k) ?? []), x]); }
    const lists = [...queues.values()];
    for (let i = 0; out.length < per; i++) {
      let any = false;
      for (const l of lists) if (l[i] && out.length < per) { out.push(l[i]); any = true; }
      if (!any) break;
    }
    if (out.length >= per) break;
  }
  return out;
}

export async function seedFromList(db: Db, o: { get?: () => Promise<any[]>; countries?: string[]; per?: number; llm?: Llm | null } = {}): Promise<number> {
  const list: any[] = await (o.get ?? (() => getJson(LIST)))();
  const per = o.per ?? autoConfig.schoolsPerCountry;
  const countries = o.countries ?? await targetCountries(db);
  let added = 0;
  for (const iso of countries) {
    const have = new Set((await db.query(`select url from watch_pages where country_iso2 = $1`, [iso])).rows.map((r: any) => r.url));
    const cands: Cand[] = [];
    const seen = new Set<string>();
    for (const u of list.filter(u => u.alpha_two_code === iso && u.web_pages?.[0])) {
      let origin: string;
      try { const x = new URL(u.web_pages[0]); if (x.protocol !== "https:" && x.protocol !== "http:") continue; origin = x.origin; } catch { continue; }
      const map = `${origin}/sitemap.xml`;
      if (have.has(map) || seen.has(origin)) continue;
      seen.add(origin);
      cands.push({ u, origin, map, state: typeof u["state-province"] === "string" && u["state-province"].trim() ? u["state-province"].trim() : null, tier: null });
    }
    if (o.llm && cands.length && per > 0) {
      const name = (await db.query(`select name from countries where iso2 = $1`, [iso])).rows[0]?.name ?? iso;
      const labels = await labelSchools(o.llm, name, cands.map(c => String(c.u.name)));
      cands.forEach((c, i) => { const l = labels.get(i); if (l) { c.state = c.state ?? l.state; c.tier = l.tier; } });
    }
    for (const c of pickSchools(cands, per)) {
      for (const [url, kind] of [[c.map, "sitemap"], [`${c.origin}/`, "index"]] as const) {
        const r = await db.query(
          `insert into watch_pages (url, kind, school, country_iso2, source_type, path_filter, state, tier) values ($1,$2,$3,$4,'university',$5,$6,$7) on conflict (url) do nothing returning id`,
          [url, kind, c.u.name, iso, FILTER, c.state, c.tier]);
        if (r.rows[0]) added++;
      }
    }
  }
  return added;
}

const open = (e: any) => {
  const d = e?.deadlines ?? [];
  if (!d.length) return true;
  const today = new Date().toISOString().slice(0, 10);
  return d.some((x: any) => x.rolling || !x.closesOn || x.closesOn >= today);
};

// Values the AI could not find on the page are published, but flagged so students and admins see they are still to be confirmed.
async function markToConfirm(db: Db, oppId: number, fields: string[]): Promise<void> {
  if (!fields.length) return;
  const note = "Not found on the source page. To be confirmed.";
  const mark = (t: string, id: number, f: string, n = note) => db.query(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ($1,$2,$3,'needs_verification',$4)`, [t, id, f, n]);
  if (fields.includes("no_deadline")) await mark("opportunity", oppId, "deadline", "The official register gives no deadline. To be confirmed.");
  if (fields.includes("tuition")) await mark("opportunity", oppId, "tuition");
  if (fields.includes("funding")) await mark("opportunity", oppId, "funding");
  if (fields.includes("deadline")) for (const d of (await db.query(`select id from deadlines where opportunity_id = $1 and closes_on is not null`, [oppId])).rows) await mark("deadline", d.id, "closes_on");
  await refreshStatus(db, oppId);
}

// Publishes in rounds until nothing is left or the time is up, so a large import does not take days.
export async function autoPublishAll(db: Db, budgetMs = 240000): Promise<{ published: number; skipped: number; waiting: number }> {
  const end = Date.now() + budgetMs, total = { published: 0, skipped: 0, waiting: 0 };
  const held: number[] = [];
  for (;;) {
    const r = await autoPublish(db, { limit: 500, held });
    total.published += r.published; total.skipped += r.skipped; total.waiting = held.length;
    if (r.published + r.skipped === 0 || Date.now() > end) return total;
  }
}

export async function autoPublish(db: Db, o: { min?: number; limit?: number; held?: number[] } = {}): Promise<{ published: number; skipped: number; waiting: number }> {
  const min = o.min ?? Number(process.env.AUTO_MIN_CONFIDENCE ?? 0.6);
  const sys = await systemId(db);
  const slow = "split_part(coalesce(external_ref, ''), ':', 1) in ('cricos', 'scorecard')";
  const done = (await db.query(`select count(*) filter (where ${slow})::int s, count(*) filter (where not ${slow})::int e from ingestion_staging where origin = 'import' and status = 'published' and reviewed_at >= date_trunc('day', now())`)).rows[0];
  const rows = (await db.query(
    `select id, extracted, c, b, u, v from (
       select x.*, row_number() over (partition by origin, slow order by turn, id) nth from (
         select id, origin, extracted, extraction_confidence::float8 c, (raw_payload->>'baseConfidence')::float8 b, raw_payload->'uncertain' u, validation_errors v,
                ${slow} slow, row_number() over (partition by split_part(coalesce(external_ref, ''), ':', 1) order by id) turn
           from ingestion_staging where origin in ('scraper','import') and status = 'pending' and not (id = any($2::bigint[]))
       ) x
     ) y where origin = 'scraper' or nth <= case when slow then $3::int else $4::int end
      order by origin = 'import', slow, nth, id limit $1`,
    [o.limit ?? 500, o.held ?? [], Math.max(0, autoConfig.registersPerDay - done.s), Math.max(0, autoConfig.europePerDay - done.e)])).rows;
  let published = 0, skipped = 0, waiting = 0;
  for (const s of rows) {
    const bad = (s.v ?? []).length || (s.b ?? s.c ?? 0) < min || !TRUSTED.includes(s.extracted?.source?.type);
    if (bad) { waiting++; o.held?.push(Number(s.id)); continue; }
    if (!open(s.extracted)) { await rejectStaged(db, s.id, sys, "All deadlines have passed"); skipped++; continue; }
    try {
      const r = await publishStaged(db, s.id, sys);
      await activate(db, r.opportunityId, sys);
      await markToConfirm(db, r.opportunityId, Array.isArray(s.u) ? s.u : []);
      published++;
    } catch (e: any) {
      if (e instanceof CatalogError && e.code === "DUPLICATE") { await rejectStaged(db, s.id, sys, "Duplicate of an existing listing"); skipped++; }
      else { console.error(`Auto publish of staged ${s.id} failed:`, e?.message); waiting++; o.held?.push(Number(s.id)); }
    }
  }
  return { published, skipped, waiting };
}

const SEED_FLAG = "auto_seed_version";
const PROG = "auto_seed_progress";

interface Prog { version: number; done: string[]; total: number; startedAt: number; completedAt: number | null }

const flag = async (db: Db, key: string) => (await db.query(`select value from app_flags where key = $1`, [key])).rows[0]?.value ?? null;
const setFlag = (db: Db, key: string, v: unknown) => db.query(`insert into app_flags (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [key, JSON.stringify(v)]);

export async function markSeeded(db: Db): Promise<void> {
  await setFlag(db, SEED_FLAG, autoConfig.seedVersion);
  await setFlag(db, PROG, { version: autoConfig.seedVersion, done: [], total: 0, startedAt: Date.now(), completedAt: Date.now() } satisfies Prog);
}

export async function seedDue(db: Db, now = new Date()): Promise<boolean> {
  const p: Prog | null = await flag(db, PROG);
  if (!p || p.version !== autoConfig.seedVersion || !p.completedAt) return true;
  return now.getTime() - p.completedAt >= autoConfig.schoolsEveryDays * 864e5;
}

export async function seedSlice(db: Db, llm: Llm | null, o: { budgetMs?: number; group?: number; get?: () => Promise<any[]>; countries?: string[] } = {}) {
  let p: Prog | null = await flag(db, PROG);
  if (!p || p.version !== autoConfig.seedVersion || (p.completedAt && await seedDue(db))) p = { version: autoConfig.seedVersion, done: [], total: 0, startedAt: Date.now(), completedAt: null };
  if (p.completedAt) return { added: 0, done: p.done.length, total: p.total, finished: true };
  const all = o.countries ?? await targetCountries(db);
  p.total = all.length;
  const aiOk = llm && autoConfig.labelSchools && (await aiLeft(db, autoConfig.aiPerDay)) > 0 ? llm : null;
  const list: any[] = await (o.get ?? (() => getJson(LIST)))();
  const get = async () => list;
  const end = Date.now() + (o.budgetMs ?? 180000);
  const group = o.group ?? 4;
  let added = 0;
  for (let first = true; ; first = false) {
    const have = new Set(p.done);
    const next = all.filter(c => !have.has(c)).slice(0, group);
    if (!next.length || (!first && Date.now() >= end)) break;
    const res = await Promise.all(next.map(iso => seedFromList(db, { get, countries: [iso], llm: aiOk }).catch(e => { console.error(`Seeding ${iso} failed:`, e?.message); return 0; })));
    added += res.reduce((a, b) => a + b, 0);
    p.done.push(...next);
    await setFlag(db, PROG, p);
  }
  const finished = all.every(c => p!.done.includes(c));
  if (finished) { p.completedAt = Date.now(); await setFlag(db, PROG, p); await setFlag(db, SEED_FLAG, autoConfig.seedVersion); }
  return { added, done: p.done.length, total: p.total, finished };
}

export async function autoRound(db: Db, llm: Llm | null, o: { seed?: boolean; minutes?: number; budgetMs?: number; registers?: boolean } = {}) {
  let seeded = 0, seedDone = 0, seedTotal = 0;
  if (o.seed) {
    try { const r = await seedSlice(db, llm, { budgetMs: o.budgetMs }); seeded = r.added; seedDone = r.done; seedTotal = r.total; }
    catch (e: any) { console.error("Seeding sources failed:", e?.message); }
  }
  const share = (n: number) => Math.max(1, Math.ceil(n * (o.minutes ?? 60) / 60));
  const lane = (n: number, l: "discover" | "read") => queueDue(db, new Date(), share(n), l).catch(e => { console.error("Queueing pages failed:", e?.message); return 0; });
  const discovered = await lane(autoConfig.discoveryPerHour, "discover");
  const left = llm ? await aiLeft(db, autoConfig.aiPerDay) : 0;
  const queued = llm ? await queueDue(db, new Date(), Math.min(share(autoConfig.programmesPerHour), left), "read").catch(e => { console.error("Queueing pages failed:", e?.message); return 0; }) : 0;
  if (o.registers && !o.seed) await runRegisters(db).catch(e => console.error("Register imports failed:", e?.message));
  const pub = process.env.AUTO_PUBLISH === "false" ? { published: 0, skipped: 0, waiting: 0 } : await autoPublishAll(db);
  return { seeded, seedDone, seedTotal, discovered, queued, aiLeft: left, ...pub };
}

export async function drain(db: Db, until: number): Promise<number> {
  let n = 0;
  while (process.env.AUTO_PUBLISH !== "false" && Date.now() < until) {
    const r = await autoPublishAll(db, until - Date.now());
    n += r.published;
    if (!r.published && !r.skipped) break;
  }
  return n;
}

export async function autoLoop(db: Db, llm: Llm | null): Promise<never> {
  for (;;) {
    let note: object;
    let wait = 36e5;
    try {
      await db.query(`insert into app_flags (key, value) values ('auto_round_started', $1::jsonb) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ at: new Date().toISOString() })]).catch(() => {});
      const seed = await seedDue(db);
      const result = await autoRound(db, llm, { seed, minutes: seed ? 5 : 60, registers: true });
      console.log("Auto round:", result);
      await sweep(db).catch(e => console.error("Clearing old page text failed:", e?.message));
      const spare = Math.min(autoConfig.translationsPerRound, await aiLeft(db, autoConfig.aiPerDay));
      const words = paced(countCalls(db, llm), autoConfig.aiGapSeconds * 1000);
      if (words && spare > 0) await translateTitles(db, words, spare).then(n => n && console.log(`Translated ${n} titles`)).catch(e => console.error("Translating titles failed:", e?.message));
      note = { result };
      if (seed && await seedDue(db)) wait = 3e5;
    } catch (e: any) { console.error("Auto round failed:", e?.message); note = { error: String(e?.message ?? e).slice(0, 300) }; }
    await db.query(`insert into app_flags (key, value) values ('auto_last_round', $1::jsonb) on conflict (key) do update set value = excluded.value`, [JSON.stringify({ at: new Date().toISOString(), ai: !!llm, ...note })]).catch(() => {});
    const next = Date.now() + wait;
    await drain(db, next).catch(e => console.error("Publishing backlog failed:", e?.message));
    await new Promise(r => setTimeout(r, Math.max(0, next - Date.now())));
  }
}
