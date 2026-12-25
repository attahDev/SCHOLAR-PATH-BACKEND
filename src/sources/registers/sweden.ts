import { createHash } from "node:crypto";
import { words } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const SUSA_URL = process.env.SUSA_URL ?? "https://api.skolverket.se/susa-navet/emil3";

const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);
const say = (node: any, lang: string) => node?.strings?.find((x: any) => x.lang === lang)?.value?.trim() || "";
const spoken: Record<string, string> = { eng: "English", swe: "Swedish" };

export type SusaPage = (kind: string, page: number) => Promise<{ items: any[]; pages: number }>;

export const fetchSusaPage: SusaPage = async (kind, page) => {
  const r = await fetch(`${SUSA_URL}/${kind}?schoolType=HS&page=${page}&size=2000`, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`Susa-navet download failed (${r.status})`);
  const j: any = await r.json();
  return { items: j[kind] ?? [], pages: j.page?.totalPages ?? 1 };
};

async function walk(get: SusaPage, kind: string, keep: (x: any) => void, wait: () => Promise<unknown>) {
  for (let p = 0, pages = 1; p < pages && p < 500; p++) {
    const r = await get(kind, p);
    pages = r.pages;
    r.items.forEach(keep);
    await wait();
  }
}

export function isMaster(info: any): boolean {
  const c = info.content ?? {};
  const title = `${say(c.title, "eng")} ${say(c.title, "swe")}`;
  const points = Number(c.credits?.credits ?? 0);
  return c.configuration?.code !== "kurs" && /master|magister/i.test(title) && (!points || (points >= 60 && points <= 180));
}

export async function readSusa(get: SusaPage, wait: () => Promise<unknown> = async () => {}) {
  const infos = new Map<string, any>(), names = new Map<string, string>(), events: any[] = [];
  await walk(get, "educationInfos", i => { if (isMaster(i)) infos.set(i.id, i); }, wait);
  await walk(get, "educationProviders", p => { const n = say(p.content?.name, "eng") || say(p.content?.name, "swe"); if (n) names.set(p.id, n); }, wait);
  await walk(get, "educationEvents", e => { if (infos.has(e.content?.education)) events.push(e); }, wait);
  return { infos, names, events };
}

export function mapSusa(data: Awaited<ReturnType<typeof readSusa>>, resolve: ResolveUni = n => n, today = new Date()): { items: Mapped[]; stats: MapStats } {
  const stats: MapStats = { rows: data.events.length, mapped: 0, skipped: {} };
  const day = today.toISOString().slice(0, 10), floor = `${today.getUTCFullYear()}-01-01`;
  const seen = new Map<string, Mapped>();
  for (const e of data.events) {
    const ev = e.content, info = data.infos.get(ev.education).content;
    if (ev.isCancelled) { bump(stats.skipped, "cancelled"); continue; }
    if ((ev.execution?.start ?? "").slice(0, 10) < floor) { bump(stats.skipped, "earlier year"); continue; }
    const provider = ev.providers?.[0], uni = data.names.get(provider);
    const title = say(info.title, "eng") || say(info.title, "swe");
    if (!uni || !title) { bump(stats.skipped, "missing name or institution"); continue; }
    const field = words(title);
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ref = `susa:${provider}:${short(title.toLowerCase())}`;
    const last = String(ev.application?.last ?? "").slice(0, 10);
    const closes = /^\d{4}-\d{2}-\d{2}$/.test(last) && last >= day ? last : undefined;
    const old = seen.get(ref);
    if (old && (old.record.deadlines.length || !closes)) continue;
    const link = [ev.url, info.url].flatMap((u: any) => u?.urls ?? []).find((u: any) => /^https?:\/\//.test(u.value))?.value;
    const points = Number(info.credits?.credits ?? 0);
    const record = {
      type: "program", title, degreeLevel: "master", fieldSlug: field, countryIso2: "SE",
      source: { url: link ?? `${SUSA_URL}/educationInfos/${encodeURIComponent(ev.education)}`, type: "government" },
      university: clean({ name: resolve(uni), countryIso2: "SE", city: ev.locations?.[0]?.town }),
      program: clean({
        durationMonths: points ? Math.round(points / 5) : undefined,
        language: (ev.languageOfInstructions ?? []).map((l: string) => spoken[l]).filter(Boolean).join(", ") || undefined,
      }),
      requirements: [],
      deadlines: closes ? [{ type: "admission", closesOn: closes }] : [],
    };
    seen.set(ref, { ref, record, uncertain: closes ? [] : ["no_deadline"] });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}
