import { words } from "./maps.js";
import { bump, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const WAHL_URL = process.env.WAHL_URL ?? "https://www.studienwahl.at";

export const CATEGORIES: Record<string, string> = {
  "geistes-und-kulturwissenschaften": "arts-humanities", "ingenieurwissenschaften": "engineering", "künstlerische-studien": "fine-arts",
  "lehramtsstudien": "education", "medizingesundheit": "medicine-health", "naturwissenschaften": "natural-sciences",
  "rechtswissenschaften": "law", "sozial-und-wirtschaftswissenschaften": "social-sciences", "theologische-studien": "theology",
};

const GERMAN: Array<[RegExp, string]> = [
  [/künstliche intelligenz|artificial intelligence/, "artificial-intelligence"], [/data science|datenwissenschaft/, "data-science"], [/cyber|it.security|it-sicherheit/, "cybersecurity"],
  [/informatik|computer|software/, "computer-science"], [/maschinenbau/, "mechanical-engineering"], [/elektrotechnik|elektronik/, "electrical-engineering"], [/bauingenieur|bauwesen/, "civil-engineering"],
  [/architektur/, "architecture"], [/zahnmedizin/, "dentistry"], [/veterin|tiermedizin/, "veterinary-medicine"], [/humanmedizin/, "medicine"], [/pflege/, "nursing"], [/pharmaz/, "pharmacy"],
  [/physiotherap/, "physiotherapy"], [/psycholog/, "psychology"], [/betriebswirtschaft|management|business/, "business-administration"], [/volkswirtschaft|ökonomie|economics/, "economics"],
  [/mathemat/, "mathematics-statistics"], [/statisti/, "statistics"], [/physik/, "physics"], [/chemie/, "chemistry"], [/biolog|biotech/, "biology"], [/lehramt/, "education"],
];

export type WahlPage = (category: string, page: number) => Promise<string>;

const clean = (s: string) => s.replace(/<[^>]+>/g, "\n").replace(/&amp;/g, "&").replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;|&raquo;|&#187;/g, m => (m === "&nbsp;" ? " " : "»"))
  .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&([aou])uml;/gi, (_, c) => ({ a: "ä", o: "ö", u: "ü", A: "Ä", O: "Ö", U: "Ü" } as Record<string, string>)[c]).replace(/&szlig;/g, "ß")
  .split("\n").map(x => x.trim()).filter(Boolean);

export function parseWahl(html: string) {
  const out: Array<{ name: string; uni: string; kind: string; path: string }> = [];
  for (const chunk of html.split(/<h[234]\b[^>]*>/i).slice(1)) {
    const end = chunk.search(/<\/h[234]>/i);
    const path = chunk.match(/href="(?:https?:\/\/www\.studienwahl\.at)?(\/studien\/[^"?#]+\.de\.html)"/i)?.[1];
    if (end < 0 || !path) continue;
    const name = clean(chunk.slice(0, end)).join(" ");
    const lines = clean(chunk.slice(end + 5, chunk.indexOf(path)).replace(/<a\b[^>]*$/i, ""));
    const at = lines.findIndex(l => /studium|lehrgang|bachelor|master|diplom/i.test(l));
    if (!name || at < 1) continue;
    out.push({ name, uni: lines[0], kind: lines[at].split("»")[0].trim(), path });
  }
  return out;
}

export async function readWahl(get: WahlPage, wait: () => Promise<unknown> = async () => {}) {
  const seen = new Map<string, ReturnType<typeof parseWahl>[number] & { category: string }>();
  for (const category of Object.keys(CATEGORIES)) {
    for (let page = 1; page <= 300; page++) {
      const fresh = parseWahl(await get(category, page)).filter(r => !seen.has(r.path));
      if (!fresh.length) break;
      for (const r of fresh) seen.set(r.path, { ...r, category });
      await wait();
    }
  }
  return [...seen.values()];
}

export function mapWahl(rows: Array<ReturnType<typeof parseWahl>[number] & { category: string }>, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const items: Mapped[] = [];
  for (const r of rows) {
    const k = r.kind.toLowerCase();
    const level = /continuing|lehrgang|doktor|phd|erweiterung/.test(k) ? null : /master|diplom/.test(k) ? "master" : /bachelor/.test(k) && !/professional/.test(k) ? "bachelor" : null;
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const name = r.name.toLowerCase();
    const field = GERMAN.find(([re]) => re.test(name))?.[1] ?? words(name) ?? CATEGORIES[r.category];
    items.push({ ref: `wahl:${r.path.split("/").pop()!.replace(/\.de\.html$/, "")}`, uncertain: ["no_deadline"], record: {
      type: "program", title: `${level === "master" ? "Master's" : "Bachelor's"} in ${r.name}`, degreeLevel: level, fieldSlug: field, countryIso2: "AT",
      source: { url: `${WAHL_URL}${r.path}`, type: "government" }, university: { name: resolve(r.uni), countryIso2: "AT" },
      program: {}, requirements: [], deadlines: [],
    } });
  }
  stats.mapped = items.length;
  return { items, stats };
}
