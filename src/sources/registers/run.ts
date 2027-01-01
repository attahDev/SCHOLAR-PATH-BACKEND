import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import type { Db } from "../../db.js";
import { assertAdmin } from "../../catalog/common.js";
import { normName } from "./maps.js";
import { mapCricos, CRICOS_URL } from "./cricos.js";
import { mapScorecardSchool, fetchScorecardPage } from "./scorecard.js";
import { mapDuo, mapMur, mapPolon, mapMonMaster, mapUk, fetchPolonPage, DUO_URL, MUR_URL, MONMASTER_URL, UK_FILE } from "./eu.js";
import { readSusa, mapSusa, fetchSusaPage, type SusaPage } from "./sweden.js";
import { politeGet, politePost } from "../fetch.js";
import { readWahl, mapWahl, WAHL_URL, type WahlPage } from "./austria.js";
import { mapDbh, fetchDbh, type DbhGet } from "./norway.js";
import { readKonfo, mapKonfo, fetchKonfoPage, type KonfoPage } from "./finland.js";
import { mapTaiwan, taiwanTotal, TAIWAN_URL } from "./taiwan.js";
import { mapKorea, koreaForm, koreaPages, KOREA_URL } from "./korea.js";
import { mapCapes, fetchCapes } from "./brazil.js";
import { mapLithuania, AIKOS_URL } from "./lithuania.js";
import type { Mapped, MapStats, ResolveUni } from "./types.js";
import { syncExisting, toLight, type Light } from "./sync.js";

export type Source = "cricos" | "scorecard" | "duo" | "mur" | "polon" | "monmaster" | "uk" | "susa" | "konfo" | "wahl" | "dbh" | "studyintaiwan" | "studyinkorea" | "capes" | "aikos";
export const SOURCES: Source[] = ["cricos", "scorecard", "duo", "mur", "polon", "monmaster", "uk", "susa", "konfo", "wahl", "dbh", "studyintaiwan", "studyinkorea", "capes", "aikos"];
export const LABEL: Record<Source, string> = { studyintaiwan: "Taiwan: Study in Taiwan programme list", studyinkorea: "South Korea: Study in Korea courses in English", cricos: "Australia: CRICOS register of courses", scorecard: "United States: College Scorecard", duo: "Netherlands: DUO programme register", mur: "Italy: MUR degree courses", polon: "Poland: POL-on study programmes", monmaster: "France: Mon Master", uk: "United Kingdom: Discover Uni (HESA, CC BY 4.0)", susa: "Sweden: Susa-navet (Skolverket)", konfo: "Finland: Studyinfo (Opintopolku)", wahl: "Austria: studienwahl.at", dbh: "Norway: DBH (HK-dir, NLOD 2.0)", capes: "Brazil: CAPES postgraduate programmes (CC BY)", aikos: "Lithuania: study programme register (data.gov.lt)" };
const FLAG = "register_imports";
const EVERY_DAYS = 30;

interface Last { rows: number; mapped: number; staged: number; existing: number; skipped: Record<string, number>; updated?: number; retired?: number; retireNote?: string }
interface State { startedAt?: string | null; completedAt?: string | null; attemptAt?: string | null; error?: string | null; requested?: boolean; last?: Last }
type All = Partial<Record<Source, State>>;

const getFlag = async (db: Db): Promise<All> => (await db.query(`select value from app_flags where key = $1`, [FLAG])).rows[0]?.value ?? {};
const putFlag = (db: Db, v: All) => db.query(`insert into app_flags (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [FLAG, JSON.stringify(v)]);
const patch = async (db: Db, s: Source, p: Partial<State>) => { const all = await getFlag(db); all[s] = { ...all[s], ...p }; await putFlag(db, all); };

export interface Deps { fetchDbh?: DbhGet; fetchWahl?: WahlPage; fetchKonfo?: KonfoPage; fetchSusa?: SusaPage; fetchPolon?: (token: string | null) => Promise<{ results: any[]; token: string | null }>; fetchText?: (url: string) => Promise<string>; fetchPage?: (key: string, page: number) => Promise<{ results: any[]; total: number }>; sleep?: (ms: number) => Promise<void>; now?: Date; fetchHtml?: (url: string) => Promise<string>; fetchForm?: (url: string, form: string) => Promise<string> }

const keyFor = (s: Source) => (s === "scorecard" ? process.env.COLLEGE_SCORECARD_API_KEY ?? "" : "ok");

export function isDue(s: State | undefined, now: Date, hasKey: boolean): boolean {
  if (!hasKey) return false;
  if (s?.requested) return true;
  if (s?.error && s.attemptAt && now.getTime() - Date.parse(s.attemptAt) < 864e5) return false; // after a failure, try again tomorrow
  if (!s?.completedAt) return true;
  return now.getTime() - Date.parse(s.completedAt) >= EVERY_DAYS * 864e5;
}

async function resolver(db: Db, iso: string): Promise<ResolveUni> {
  const rows = (await db.query(`select u.name from universities u join countries c on c.id = u.country_id where c.iso2 = $1`, [iso])).rows;
  const byNorm = new Map<string, string>(rows.map((r: any) => [normName(r.name), r.name]));
  return (name: string) => byNorm.get(normName(name)) ?? name; // reuse a school the crawler already knows, so it is not listed twice
}

export async function stageBatch(db: Db, items: Mapped[]): Promise<number> {
  let inserted = 0;
  for (let i = 0; i < items.length; i += 250) {
    const chunk = items.slice(i, i + 250), params: unknown[] = [];
    const values = chunk.map((m, j) => {
      params.push(m.record.source.url, JSON.stringify({ ref: m.ref, uncertain: m.uncertain, baseConfidence: 1 }), JSON.stringify(m.record), m.ref);
      const b = j * 4;
      return `('import', $${b + 1}, $${b + 2}, $${b + 3}, 1, '[]', $${b + 4})`;
    });
    const r = await db.query(
      `insert into ingestion_staging (origin, source_url, raw_payload, extracted, extraction_confidence, validation_errors, external_ref)
       values ${values.join(",")} on conflict (external_ref) where external_ref is not null do nothing returning id`, params);
    inserted += r.rows.length;
  }
  return inserted;
}

async function runCricos(db: Db, d: Deps): Promise<{ last: Last; light: Light[] }> {
  const get = d.fetchText ?? (async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error(`CRICOS download failed (${r.status})`); return r.text(); });
  const { items, stats } = mapCricos(await get(CRICOS_URL), await resolver(db, "AU"));
  const staged = await stageBatch(db, items);
  return { last: { rows: stats.rows, mapped: stats.mapped, staged, existing: items.length - staged, skipped: stats.skipped }, light: toLight(items) };
}

async function runScorecard(db: Db, d: Deps): Promise<{ last: Last; light: Light[] }> {
  const key = keyFor("scorecard"), page = d.fetchPage ?? ((k: string, p: number) => fetchScorecardPage(k, p));
  const sleep = d.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  const resolve = await resolver(db, "US");
  const stats: MapStats = { rows: 0, mapped: 0, skipped: {} };
  let staged = 0, mapped = 0;
  const light: Light[] = [];
  for (let p = 0, pages = 1; p < pages; p++) {
    const { results, total } = await page(key, p);
    pages = Math.ceil(total / 100);
    if (!results.length) break;
    const items = results.flatMap(s => mapScorecardSchool(s, resolve, stats));
    staged += await stageBatch(db, items); mapped += items.length; light.push(...toLight(items));
    await sleep(1500); // stay well inside the key's hourly limit
  }
  if (!stats.rows) throw new Error("College Scorecard returned schools but no programme lists. The programme field names may have changed.");
  return { last: { rows: stats.rows, mapped: stats.mapped, staged, existing: mapped - staged, skipped: stats.skipped }, light };
}

async function finish(db: Db, items: Mapped[], stats: MapStats): Promise<{ last: Last; light: Light[] }> {
  if (!items.length) throw new Error(`No courses could be read from ${stats.rows} rows: ${JSON.stringify(stats.skipped)}`);
  const staged = await stageBatch(db, items);
  return { last: { rows: stats.rows, mapped: stats.mapped, staged, existing: items.length - staged, skipped: stats.skipped }, light: toLight(items) };
}

async function runFile(db: Db, d: Deps, url: string, iso: string, map: (t: string, r: ResolveUni) => { items: Mapped[]; stats: MapStats }) {
  const get = d.fetchText ?? (async (u: string) => { const r = await fetch(u, { signal: AbortSignal.timeout(120000) }); if (!r.ok) throw new Error(`Download failed (${r.status})`); return r.text(); });
  const { items, stats } = map(await get(url), await resolver(db, iso));
  return finish(db, items, stats);
}

async function runPolon(db: Db, d: Deps) {
  const page = d.fetchPolon ?? fetchPolonPage, sleep = d.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  const rows: any[] = [];
  for (let token: string | null = null, n = 0; n < 500; n++) {
    const p: { results: any[]; token: string | null } = await page(token);
    if (!p.results.length) break;
    rows.push(...p.results);
    token = p.token;
    if (!token) break;
    await sleep(500);
  }
  const { items, stats } = mapPolon(rows, await resolver(db, "PL"));
  return finish(db, items, stats);
}

async function runWahl(db: Db, d: Deps) {
  const sleep = d.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  const get = d.fetchWahl ?? (async (category: string, page: number) => (await politeGet(`${WAHL_URL}/studien/${encodeURIComponent(category)}/?page=${page}&per-page=10`)).body);
  const { items, stats } = mapWahl(await readWahl(get, () => sleep(1000)), await resolver(db, "AT"));
  return finish(db, items, stats);
}

async function runDbh(db: Db, d: Deps) {
  const { items, stats } = mapDbh(await (d.fetchDbh ?? fetchDbh)(), await resolver(db, "NO"), (d.now ?? new Date()).getFullYear());
  return finish(db, items, stats);
}

async function runKonfo(db: Db, d: Deps) {
  const sleep = d.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  const { items, stats } = mapKonfo(await readKonfo(d.fetchKonfo ?? fetchKonfoPage, () => sleep(500)), await resolver(db, "FI"));
  return finish(db, items, stats);
}

async function runSusa(db: Db, d: Deps) {
  const sleep = d.sleep ?? ((ms: number) => new Promise(r => setTimeout(r, ms)));
  const { items, stats } = mapSusa(await readSusa(d.fetchSusa ?? fetchSusaPage, () => sleep(500)), await resolver(db, "SE"), d.now);
  return finish(db, items, stats);
}

async function runTaiwan(db: Db, d: Deps): Promise<{ last: Last; light: Light[] }> {
  const get = d.fetchHtml ?? (async (u: string) => (await politeGet(u)).body);
  const resolve = await resolver(db, "TW");
  const stats: MapStats = { rows: 0, mapped: 0, skipped: {} };
  let staged = 0, mapped = 0, failed = 0;
  for (let p = 1, pages = 1; p <= pages; p++) {
    let html: string;
    try { html = await get(`${TAIWAN_URL}?p=${p}`).catch(() => get(`${TAIWAN_URL}?p=${p}`)); }
    catch (e) {
      if (p === 1 || ++failed > 10) throw e;
      continue;
    }
    const items = mapTaiwan(html, p, resolve, stats);
    if (p === 1) {
      if (!items.length) throw new Error("Study in Taiwan returned no programmes. The page layout may have changed.");
      pages = Math.min(500, Math.ceil(taiwanTotal(html) / 10) || 1);
    }
    staged += await stageBatch(db, items); mapped += items.length;
  }
  return { last: { rows: stats.rows, mapped: stats.mapped, staged, existing: mapped - staged, skipped: stats.skipped }, light: [] };
}

async function runKorea(db: Db, d: Deps): Promise<{ last: Last; light: Light[] }> {
  const post = d.fetchForm ?? (async (u: string, f: string) => (await politePost(u, f)).body);
  const all = process.env.KOREA_ALL === "true";
  const resolve = await resolver(db, "KR");
  const stats: MapStats = { rows: 0, mapped: 0, skipped: {} };
  let staged = 0, mapped = 0, failed = 0;
  for (let p = 1, pages = 1; p <= pages; p++) {
    const get = () => post(KOREA_URL, koreaForm(p, all));
    let html: string;
    try { html = await get().catch(get); }
    catch (e) {
      if (p === 1 || ++failed > 20) throw e;
      continue;
    }
    const items = mapKorea(html, resolve, stats, all);
    if (p === 1) {
      if (!stats.rows) throw new Error("Study in Korea returned no courses. The page layout or search form may have changed.");
      pages = Math.min(1500, koreaPages(html) || 1);
    }
    staged += await stageBatch(db, items); mapped += items.length;
  }
  return { last: { rows: stats.rows, mapped: stats.mapped, staged, existing: mapped - staged, skipped: stats.skipped }, light: [] };
}

const running = new Set<Source>();

export async function runRegisters(db: Db, o: Deps & { only?: Source } = {}): Promise<Record<string, string>> {
  const now = o.now ?? new Date(), out: Record<string, string> = {};
  for (const s of SOURCES) {
    if (o.only && o.only !== s) continue;
    const state = (await getFlag(db))[s];
    if (running.has(s) || !isDue(state, now, !!keyFor(s))) { out[s] = "not due"; continue; }
    running.add(s);
    try {
      await patch(db, s, { startedAt: now.toISOString(), attemptAt: now.toISOString(), requested: false });
      const { last, light } = s === "cricos" ? await runCricos(db, o) : s === "scorecard" ? await runScorecard(db, o)
        : s === "duo" ? await runFile(db, o, DUO_URL, "NL", mapDuo) : s === "mur" ? await runFile(db, o, MUR_URL, "IT", mapMur) : s === "uk" ? await runFile(db, { ...o, fetchText: o.fetchText ?? (async (p: string) => gunzipSync(await readFile(p)).toString("utf8")) }, UK_FILE, "GB", mapUk)
        : s === "monmaster" ? await runFile(db, o, MONMASTER_URL, "FR", mapMonMaster) : s === "susa" ? await runSusa(db, o) : s === "konfo" ? await runKonfo(db, o) : s === "wahl" ? await runWahl(db, o) : s === "dbh" ? await runDbh(db, o) : s === "studyintaiwan" ? await runTaiwan(db, o) : s === "studyinkorea" ? await runKorea(db, o) : s === "capes" ? await runFile(db, { ...o, fetchText: o.fetchText ?? (() => fetchCapes()) }, "capes", "BR", mapCapes) : s === "aikos" ? await runFile(db, o, AIKOS_URL, "LT", mapLithuania) : await runPolon(db, o);
      const { systemId } = await import("../auto.js");
      const sync = s === "studyintaiwan" || s === "studyinkorea" ? {} : await syncExisting(db, s, light, state?.last?.mapped, await systemId(db)).catch(e => { console.error(`Register sync ${s} failed:`, e?.message); return { updated: 0, retired: 0, retireNote: "Updating existing courses failed. It will be retried next month." }; });
      Object.assign(last, sync);
      await patch(db, s, { completedAt: (o.now ?? new Date()).toISOString(), error: null, last });
      out[s] = `staged ${last.staged}`;
    } catch (e: any) {
      await patch(db, s, { error: String(e?.message ?? e).slice(0, 400) });
      console.error(`Register import ${s} failed:`, e?.message);
      out[s] = "failed";
    } finally { running.delete(s); }
  }
  return out;
}

export async function registerStatus(db: Db) {
  const all = await getFlag(db);
  const pending = Number((await db.query(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'pending'`)).rows[0].n);
  return {
    pending,
    sources: SOURCES.map(s => ({ source: s, label: LABEL[s], needsKey: !keyFor(s), ...all[s] })),
  };
}

export async function requestRegisterImport(db: Db, adminId: string, source: string): Promise<void> {
  await assertAdmin(db, adminId);
  if (!SOURCES.includes(source as Source)) throw new Error("Unknown source");
  await patch(db, source as Source, { requested: true });
  runRegisters(db, { only: source as Source }).catch(e => console.error("Register import failed:", e?.message));
}
