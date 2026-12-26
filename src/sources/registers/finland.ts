import { createHash } from "node:crypto";
import { words, sentenceCase } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const KONFO_URL = process.env.KONFO_URL ?? "https://opintopolku.fi/konfo-backend/external/search/toteutukset-koulutuksittain";

export type KonfoPage = (page: number) => Promise<{ total: number; hits: any[] }>;

export const fetchKonfoPage: KonfoPage = async page => {
  const r = await fetch(`${KONFO_URL}?koulutustyyppi=yo,amk&lng=en&sort=name&order=asc&page=${page}&size=100`, { signal: AbortSignal.timeout(120000) });
  if (!r.ok) throw new Error(`Studyinfo download failed (${r.status})`);
  const j: any = await r.json();
  return { total: j.total ?? 0, hits: j.hits ?? [] };
};

export async function readKonfo(get: KonfoPage, wait: () => Promise<unknown> = async () => {}) {
  const hits: any[] = [];
  for (let p = 1; p <= 200; p++) {
    const r = await get(p);
    hits.push(...r.hits);
    if (p * 100 >= r.total) break;
    await wait();
  }
  return hits;
}

const say = (v: any) => (v?.en || v?.fi || v?.sv || "").trim();

export function mapKonfo(hits: any[], resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const stats: MapStats = { rows: hits.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const h of hits) {
    for (const t of h.toteutukset ?? []) {
      const uni = say(t.oppilaitosNimi), name = say(t.toteutusNimi) || say(h.nimi);
      if (!t.toteutusOid || !uni || !name) { bump(stats.skipped, "missing code, name or institution"); continue; }
      const credits = Number(h.opintojenLaajuusNumero ?? h.opintojenLaajuusNumeroMin ?? 0);
      const level = /master|maisteri|ylempi|yamk/i.test(name) || (credits >= 60 && credits <= 150) ? "master"
        : /bachelor|kandidaat|\bamk\b/i.test(name) || credits >= 180 ? "bachelor" : null;
      if (!level) { bump(stats.skipped, "level not known"); continue; }
      const field = words(name) ?? words(say(h.nimi));
      if (!field) { bump(stats.skipped, "field not recognised"); continue; }
      const title = /master|bachelor/i.test(name) ? name : `${level === "master" ? "Master's" : "Bachelor's"} in ${sentenceCase(name)}`;
      const ref = `konfo:${createHash("sha1").update(`${uni}|${title}`.toLowerCase()).digest("hex").slice(0, 16)}`;
      seen.set(ref, { ref, uncertain: ["no_deadline"], record: {
        type: "program", title, degreeLevel: level, fieldSlug: field, countryIso2: "FI",
        source: { url: `https://opintopolku.fi/konfo/en/toteutus/${t.toteutusOid}`, type: "government" },
        university: { name: resolve(uni), countryIso2: "FI" },
        program: clean({ durationMonths: credits >= 60 && credits <= 360 ? Math.round(credits / 5) : undefined }), requirements: [], deadlines: [],
      } });
    }
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}
