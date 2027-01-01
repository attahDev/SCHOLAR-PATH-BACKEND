import { htmlToText } from "../fetch.js";
import { iscedf } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const TAIWAN_URL = "https://www.studyintaiwan.org/how-to-apply/program";

const LEVEL: Record<string, string> = { "bachelor": "bachelor", "master": "master", "ph.d.": "phd" };
const text = (s: string | undefined) => htmlToText(s ?? "").replace(/\s+/g, " ").trim();

export const taiwanTotal = (html: string) => Number(html.match(/class="numOfResults">\s*(\d+)/)?.[1] ?? 0);

export function mapTaiwan(html: string, page: number, resolve: ResolveUni, stats: MapStats): Mapped[] {
  const items: Mapped[] = [];
  for (const block of html.split(/<div class="item[ "]/).slice(1)) {
    stats.rows++;
    const school = text(block.match(/class="typename">([^<]*)</)?.[1]);
    const head = block.match(/class="title" data-id="(\d+)" data-code="([^"]*)">([^<]*)</);
    const title = text(head?.[3]).replace(/^\d{3}\s+/, "");
    if (!head || !school || !title) { bump(stats.skipped, "missing school or programme name"); continue; }
    const field = iscedf(head[2]);
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const tags = [...block.matchAll(/<u>([^<]*)<\/u>/g)].flatMap(m => m[1].split(",")).map(s => s.trim().toLowerCase());
    const levels = [...new Set(tags.map(t => LEVEL[t]).filter(Boolean))];
    if (!levels.length) { bump(stats.skipped, "level not imported"); continue; }
    const site = block.match(/class="focus-button onw[^"]*" href="(https?:\/\/[^"]+)"/)?.[1]?.replace(/&amp;/g, "&");
    const language = [...block.matchAll(/bi-translate"><\/i>([^<]*)</g)].map(m => text(m[1])).join(", ");
    for (const level of levels) {
      const record = {
        type: "program", title, degreeLevel: level, fieldSlug: field, countryIso2: "TW",
        applicationUrl: site && URL.canParse(site) ? site : undefined,
        source: { url: `${TAIWAN_URL}?p=${page}`, type: "government" },
        university: { name: resolve(school), countryIso2: "TW" },
        program: clean({ language }),
        requirements: [], deadlines: [],
      };
      items.push({ ref: `studyintaiwan:${head[1]}:${level}`, record: clean(record), uncertain: ["no_deadline"] });
      stats.mapped++;
    }
  }
  return items;
}
