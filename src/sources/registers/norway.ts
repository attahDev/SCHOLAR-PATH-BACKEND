import { words } from "./maps.js";
import { headerKey } from "./csv.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const DBH_URL = process.env.DBH_URL ?? "https://dbh.hkdir.no/api/Tabeller/hentJSONTabellData";

export type DbhGet = () => Promise<any[]>;

export const fetchDbh: DbhGet = async () => {
  const r = await fetch(DBH_URL, {
    method: "POST", headers: { "content-type": "application/json" }, signal: AbortSignal.timeout(180000),
    body: JSON.stringify({ tabell_id: 347, api_versjon: 1, statuslinje: "N", kodetekst: "J", desimal_separator: ".", variabler: ["*"], sortBy: [],
      filter: [{ variabel: "Årstall", selection: { filter: "top", values: ["1"] } }] }),
  });
  if (!r.ok) throw new Error(`DBH download failed (${r.status})`);
  const j: any = await r.json();
  return Array.isArray(j) ? j : j.data ?? [];
};

const BROAD: Record<string, string> = { "2": "arts-humanities", "3": "education", "4": "social-sciences", "5": "business", "6": "natural-sciences", "7": "medicine-health", "8": "agriculture", "9": "tourism-hospitality" };
const NORWEGIAN: Array<[RegExp, string]> = [
  [/kunstig intelligens/, "artificial-intelligence"], [/informatikk|datateknologi|dataingeni/, "computer-science"], [/sykepleie/, "nursing"], [/medisin\b/, "medicine"],
  [/rettsvitenskap|jus\b/, "law"], [/økonomi og administrasjon/, "business-administration"], [/samfunnsøkonomi/, "economics"], [/lærer|pedagogikk/, "education"], [/psykologi/, "psychology"], [/ingeni/, "engineering"],
];

export function mapDbh(raw: any[], resolve: ResolveUni = n => n, year = new Date().getFullYear()): { items: Mapped[]; stats: MapStats } {
  const rows = raw.map(r => Object.fromEntries(Object.entries(r).map(([k, v]) => [headerKey(k), String(v ?? "").trim()])) as Record<string, string>);
  const required = ["institusjonsnavn", "studieprogramkode", "studieprogramnavn", "niv kode"];
  const missing = required.filter(h => rows.length && !(h in rows[0]));
  if (missing.length) throw new Error(`The DBH reply does not look as expected. Missing fields: ${missing.join(", ")}. Found: ${Object.keys(rows[0]).join(", ")}`);
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of rows) {
    const uni = r["institusjonsnavn"], code = r["studieprogramkode"], name = r["engelsk navn"] || r["studieprogramnavn"];
    if (!uni || !code || !name) { bump(stats.skipped, "missing code, name or institution"); continue; }
    const until = Number((r["tilbys til"] ?? "").slice(0, 4));
    if (until >= 2000 && until < year) { bump(stats.skipped, "closed to new students"); continue; }
    const nivaa = r["niv kode"].toUpperCase();
    const level = /^(M2|ME|MX|M5|PR)$/.test(nivaa) ? "master" : /^B\d/.test(nivaa) ? "bachelor" : null;
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const local = r["studieprogramnavn"].toLowerCase();
    const field = words(r["engelsk navn"] ?? "") ?? NORWEGIAN.find(([re]) => re.test(local))?.[1] ?? BROAD[(r["nus kode"] ?? "")[1]];
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const credits = Number(r["studiepoeng"]);
    const ref = `dbh:${r["institusjonskode"]}:${code}`;
    const title = /master|bachelor/i.test(name) ? name : `${level === "master" ? "Master's" : "Bachelor's"} in ${name}`;
    seen.set(ref, { ref, uncertain: ["no_deadline"], record: {
      type: "program", title, degreeLevel: level, fieldSlug: field, countryIso2: "NO",
      source: { url: `https://dbh.hkdir.no/datainnhold/tabell-dokumentasjon/347#${encodeURIComponent(ref.slice(4))}`, type: "government" },
      university: { name: resolve(uni), countryIso2: "NO" },
      program: clean({ durationMonths: credits >= 60 && credits <= 360 ? Math.round(credits / 5) : undefined }), requirements: [], deadlines: [],
    } });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}
