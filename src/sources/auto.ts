import type { Db } from "../db.js";
import { publishStaged, rejectStaged } from "../catalog/staging.js";
import { activate } from "../catalog/lifecycle.js";
import { CatalogError } from "../catalog/common.js";
import { queueDue } from "./watch.js";
import type { Llm } from "../ai/gemini.js";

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
  const env = process.env.AUTO_COUNTRIES;
  if (env) return env.split(",").map(s => s.trim().toUpperCase()).filter(Boolean);
  return (await db.query(`select iso2 from countries where launch_destination order by iso2`)).rows.map((r: any) => r.iso2);
}

export async function seedFromList(db: Db, o: { get?: () => Promise<any[]>; countries?: string[]; per?: number } = {}): Promise<number> {
  const list: any[] = await (o.get ?? (() => getJson(LIST)))();
  const per = o.per ?? Number(process.env.AUTO_SITES_PER_COUNTRY ?? 40);
  const countries = o.countries ?? await targetCountries(db);
  let added = 0;
  for (const iso of countries) {
    const have = new Set((await db.query(`select url from watch_pages where country_iso2 = $1`, [iso])).rows.map((r: any) => r.url));
    const rows = list.filter(u => u.alpha_two_code === iso && u.web_pages?.[0]).sort((a, b) => String(a.name).localeCompare(String(b.name)));
    let n = 0;
    for (const u of rows) {
      if (n >= per) break;
      let origin: string;
      try { const x = new URL(u.web_pages[0]); if (x.protocol !== "https:" && x.protocol !== "http:") continue; origin = x.origin; } catch { continue; }
      const map = `${origin}/sitemap.xml`;
      if (have.has(map)) continue;
      n++;
      for (const [url, kind] of [[map, "sitemap"], [`${origin}/`, "index"]] as const) {
        const r = await db.query(
          `insert into watch_pages (url, kind, school, country_iso2, source_type, path_filter) values ($1,$2,$3,$4,'university',$5) on conflict (url) do nothing returning id`,
          [url, kind, u.name, iso, FILTER]);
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

export async function autoPublish(db: Db, o: { min?: number } = {}): Promise<{ published: number; skipped: number; waiting: number }> {
  const min = o.min ?? Number(process.env.AUTO_MIN_CONFIDENCE ?? 0.8);
  const sys = await systemId(db);
  const rows = (await db.query(
    `select id, extracted, extraction_confidence::float8 c, validation_errors v from ingestion_staging where origin = 'scraper' and status = 'pending' order by id limit 200`)).rows;
  let published = 0, skipped = 0, waiting = 0;
  for (const s of rows) {
    const bad = (s.v ?? []).length || (s.c ?? 0) < min || !TRUSTED.includes(s.extracted?.source?.type);
    if (bad) { waiting++; continue; }
    if (!open(s.extracted)) { await rejectStaged(db, s.id, sys, "All deadlines have passed"); skipped++; continue; }
    try {
      const r = await publishStaged(db, s.id, sys);
      await activate(db, r.opportunityId, sys);
      published++;
    } catch (e: any) {
      if (e instanceof CatalogError && e.code === "DUPLICATE") { await rejectStaged(db, s.id, sys, "Duplicate of an existing listing"); skipped++; }
      else { console.error(`Auto publish of staged ${s.id} failed:`, e?.message); waiting++; }
    }
  }
  return { published, skipped, waiting };
}

export async function autoRound(db: Db, llm: Llm | null, o: { seed?: boolean } = {}) {
  const seeded = o.seed ? await seedFromList(db).catch(e => { console.error("Seeding sources failed:", e?.message); return 0; }) : 0;
  const queued = llm ? await queueDue(db, new Date(), Number(process.env.WATCH_PER_HOUR ?? 25)).catch(e => { console.error("Queueing pages failed:", e?.message); return 0; }) : 0;
  const pub = process.env.AUTO_PUBLISH === "false" ? { published: 0, skipped: 0, waiting: 0 } : await autoPublish(db);
  return { seeded, queued, ...pub };
}

export async function seedDue(db: Db, now = new Date()): Promise<boolean> {
  const days = Number(process.env.SCHOOLS_EVERY_DAYS ?? 30);
  const last = (await db.query(`select max(created_at) t from watch_pages where path_filter = $1`, [FILTER])).rows[0]?.t;
  return !last || now.getTime() - new Date(last).getTime() >= days * 864e5;
}

export async function autoLoop(db: Db, llm: Llm | null): Promise<never> {
  for (;;) {
    try { console.log("Auto round:", await autoRound(db, llm, { seed: await seedDue(db) })); }
    catch (e: any) { console.error("Auto round failed:", e?.message); }
    await new Promise(r => setTimeout(r, 36e5));
  }
}
