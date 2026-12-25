import { createHash } from "node:crypto";
import { parseCsv, headerKey } from "./csv.js";
import { iscedf, words, sentenceCase } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const DUO_URL = process.env.DUO_URL
  ?? "https://onderwijsdata.duo.nl/dataset/c416acd1-e083-4ec6-9203-3b20f98fe143/resource/f25db392-dad0-449a-b09a-ab5cb3f6063d/download/ho_opleidingserkenningen.csv";
export const MUR_URL = process.env.MUR_URL
  ?? "https://dati-ustat.mur.gov.it/dataset/bed0c71e-9f86-4a0f-a266-963b6f7bbbd2/resource/c0e63906-7190-4568-892b-0cf399f56071/download/corsidilaurea_2010-2024.csv";
export const POLON_URL = process.env.POLON_URL ?? "https://radon.nauka.gov.pl/opendata/polon/courses";

export const MONMASTER_URL = process.env.MONMASTER_URL
  ?? "https://data.enseignementsup-recherche.gouv.fr/api/explore/v2.1/catalog/datasets/fr-esr-mon_master/exports/csv";

export const SECTORS: Record<string, string> = {
  "01": "mathematics-statistics", "02": "physics", "03": "chemistry", "04": "mathematics-statistics", "05": "earth-science", "06": "biology", "10": "sports-science-general",
  "11": "mechanical-engineering", "12": "civil-engineering", "13": "materials-engineering", "14": "computer-science", "15": "electrical-engineering", "16": "industrial-engineering",
  "17": "linguistics", "19": "literature", "20": "literature", "21": "fine-arts", "22": "modern-languages", "23": "modern-languages", "24": "modern-languages",
  "26": "philosophy", "27": "history", "28": "geography", "29": "architecture-design", "30": "anthropology", "31": "religious-studies", "32": "psychology", "33": "sociology",
  "34": "education", "35": "media-communication", "36": "law", "37": "political-science", "38": "economics", "39": "business-administration", "40": "social-sciences",
  "42": "mathematics-statistics", "43": "natural-sciences", "50": "theology", "61": "law", "62": "business", "63": "business", "64": "arts-humanities", "66": "social-sciences", "67": "arts-humanities", "68": "natural-sciences",
};
const MENTIONS: Array<[RegExp, string]> = [
  [/^CYBERSECURITE/, "cybersecurity"], [/^INTELLIGENCE ARTIFICIELLE/, "artificial-intelligence"], [/^SCIENCE DES DONNEES/, "data-science"],
];

const PREFIX: Record<string, string> = { bachelor: "Bachelor's", master: "Master's", phd: "PhD" };
const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

function table(text: string, name: string, required: string[]) {
  const first = text.slice(0, text.indexOf("\n"));
  const delim = first.split(";").length > first.split(",").length ? ";" : ",";
  const all = parseCsv(text, delim);
  const headers = (all[0] ?? []).map(headerKey);
  const missing = required.filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`The ${name} file does not look as expected. Missing columns: ${missing.join(", ")}. Found: ${headers.slice(0, 30).join(", ")}`);
  return all.slice(1).filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()])) as Record<string, string>);
}

function record(iso: string, level: string, field: string, name: string, uni: string, url: string, months?: number) {
  return {
    type: "program", title: `${PREFIX[level]} in ${sentenceCase(name)}`, degreeLevel: level, fieldSlug: field, countryIso2: iso,
    source: { url, type: "government" }, university: { name: uni, countryIso2: iso },
    program: clean({ durationMonths: months }), requirements: [], deadlines: [],
  };
}

export function mapDuo(text: string, resolve: ResolveUni = n => n, today = new Date()): { items: Mapped[]; stats: MapStats } {
  const rows = table(text, "DUO", ["instellingscode", "instellingsnaam", "erkendeopleidingscode", "opleidingseenheid naam", "niveau"]);
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of rows) {
    const code = r["erkendeopleidingscode"], uni = r["instellingsnaam"], niveau = r["niveau"] ?? "";
    const name = r["opleidingseenheid internationale naam"] || r["opleidingseenheid naam"];
    if (!code || !uni || !name) { bump(stats.skipped, "missing code, name or institution"); continue; }
    const end = r["instroom einddatum"];
    if (end) { const d = Date.parse(end.replace(/^(\d{2})-(\d{2})-(\d{4})$/, "$3-$2-$1")); if (!Number.isFinite(d) || d < today.getTime()) { bump(stats.skipped, "closed to new students"); continue; } }
    const level = /-BA$/.test(niveau) ? "bachelor" : /-(MA|PM)$/.test(niveau) ? "master" : null;
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const field = iscedf(r["isced"] ?? "") ?? words(`${name} ${r["opleidingseenheid naam"]}`);
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ects = Number(r["studielast"]);
    const ref = `duo:${r["instellingscode"]}:${code}`;
    seen.set(ref, { ref, uncertain: ["no_deadline"], record: record("NL", level, field, name, resolve(uni),
      `https://onderwijsdata.duo.nl/datasets/ho_opleidingsoverzicht#${r["instellingscode"]}-${code}`, ects >= 30 && ects <= 360 ? Math.round(ects / 5) : undefined) });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}

export function mapMur(text: string, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const rows = table(text, "MUR", ["annoa", "ateneocod", "ateneonome", "classenumero", "classenome", "corsonome"]);
  const latest = rows.reduce((m, r) => (r["annoa"] > m ? r["annoa"] : m), "");
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of rows) {
    if (r["annoa"] !== latest) { bump(stats.skipped, "earlier academic year"); continue; }
    const uni = r["ateneonome"], name = r["corsonome"], cls = (r["classenumero"] ?? "").toUpperCase();
    if (!uni || !name) { bump(stats.skipped, "missing name or institution"); continue; }
    const level = /^LM/.test(cls) ? "master" : /^L($|[^A-Z])/.test(cls) ? "bachelor" : null;
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const field = words(name) ?? words(r["classenome"] ?? "");
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ref = `mur:${r["ateneocod"]}:${short(`${cls}|${name.toLowerCase()}`)}`;
    seen.set(ref, { ref, uncertain: ["no_deadline"], record: record("IT", level, field, name, resolve(uni), `https://dati-ustat.mur.gov.it/dataset/metadati/resource/c0e63906-7190-4568-892b-0cf399f56071#${ref.slice(4)}`) });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}

export function mapMonMaster(text: string, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const rows = table(text, "Mon Master", ["session", "eta uai", "eta nom", "inm", "mention", "secteur disci"]);
  const latest = rows.reduce((m, r) => (r["session"] > m ? r["session"] : m), "");
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of rows) {
    if (r["session"] !== latest) { bump(stats.skipped, "earlier year"); continue; }
    const uni = r["eta nom"], mention = r["mention"], code = r["inmp"] || r["inm"];
    if (!uni || !mention || !code) { bump(stats.skipped, "missing code, name or institution"); continue; }
    const field = MENTIONS.find(([re]) => re.test(mention))?.[1] ?? SECTORS[(r["secteur disci"] ?? "").padStart(2, "0")];
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ref = `monmaster:${r["eta uai"]}:${code}`;
    const name = r["parcours"] ? `${sentenceCase(mention)}: ${r["parcours"]}` : sentenceCase(mention);
    seen.set(ref, { ref, uncertain: ["no_deadline"], record: record("FR", "master", field, name, resolve(uni),
      `https://data.enseignementsup-recherche.gouv.fr/explore/dataset/fr-esr-mon_master#${r["eta uai"]}-${code}`, 24) });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}

export function mapPolon(rows: any[], resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const items: Mapped[] = [];
  for (const r of rows) {
    const uni = r.leadingInstitutionName ?? r.mainInstitutionName, name = r.courseName;
    if (!r.courseUuid || !uni || !name) { bump(stats.skipped, "missing code, name or institution"); continue; }
    if (String(r.currentStatusCode) !== "3" || r.liquidationDate) { bump(stats.skipped, "not running"); continue; }
    const level = /pierwszego/i.test(r.levelName ?? "") ? "bachelor" : /drugiego|jednolite/i.test(r.levelName ?? "") ? "master" : null;
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const field = iscedf(String(r.iscedCode ?? ""));
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const semesters = Math.max(0, ...(r.courseInstances ?? []).map((i: any) => Number(i.numberOfSemesters) || 0));
    items.push({ ref: `polon:${r.courseUuid}`, uncertain: ["no_deadline"],
      record: record("PL", level, field, name, resolve(uni), `${POLON_URL}#${r.courseUuid}`, semesters ? semesters * 6 : undefined) });
  }
  stats.mapped = items.length;
  return { items, stats };
}

export async function fetchPolonPage(token: string | null): Promise<{ results: any[]; token: string | null }> {
  const url = `${POLON_URL}?resultNumbers=100${token ? `&token=${encodeURIComponent(token)}` : ""}`;
  const r = await fetch(url, { signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`POL-on download failed (${r.status})`);
  const j: any = await r.json();
  return { results: j.results ?? [], token: j.pagination?.token ?? null };
}
