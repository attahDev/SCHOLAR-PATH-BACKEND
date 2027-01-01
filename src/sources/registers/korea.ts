import { htmlToText } from "../fetch.js";
import { words } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const KOREA_SITE = "https://www.studyinkorea.go.kr";
export const KOREA_URL = `${KOREA_SITE}/en/search_v1.do`;

const ENGLISH = "50%~75%|75%~90%|Above 90%";
const LEVEL: Record<string, string> = { "08001": "bachelor", "08002": "master", "08003": "phd", "08004": "phd" };
const BROAD: Record<string, string> = {
  "engineering": "engineering", "natural science": "natural-sciences", "humanities": "social-sciences", "social science": "social-sciences",
  "art": "arts-humanities", "physical education": "arts-humanities", "medic": "medicine-health",
};
const text = (s: string | undefined) => htmlToText(s ?? "").replace(/\s+/g, " ").trim();
const field = (title: string, major: string) =>
  words(title) ?? Object.entries(BROAD).find(([k]) => major.toLowerCase().includes(k))?.[1] ?? null;

export const koreaForm = (page: number, all = false) => new URLSearchParams({
  menu: "학과", section: "학과", nh: "30", st: String(page), adv: "0", sw: "0", searchType: "0", rf: "@date", field: "@all", qt: "",
  englDvr: all ? "" : ENGLISH,
}).toString();

export const koreaPages = (html: string) =>
  Number(html.match(/goToPage\('(\d+)'\)/)?.[1]) || Math.ceil(Number((html.match(/class="total">\s*([\d,]+)/)?.[1] ?? "0").replace(/,/g, "")) / 30);

export function mapKorea(html: string, resolve: ResolveUni, stats: MapStats, all = false): Mapped[] {
  const items: Mapped[] = [];
  for (const block of html.split('class="card-title-item"').slice(1)) {
    stats.rows++;
    const href = block.match(/href="([^"]*universityInfo\.do\?[^"]*)"/)?.[1]?.replace(/&amp;/g, "&");
    const ids = href ? new URL(href, KOREA_SITE).searchParams : null;
    const univ = ids?.get("univCd"), course = ids?.get("courseCd"), major = ids?.get("majorCd");
    const title = text(block.match(/class="title">([\s\S]*?)<p/)?.[1]);
    const school = text(block.match(/<strong class="notranslate">([\s\S]*?)<\/strong>/)?.[1]);
    if (!href || !univ || !course || !major || !title || !school) { bump(stats.skipped, "missing school or programme name"); continue; }
    const level = LEVEL[course];
    if (!level) { bump(stats.skipped, "level not imported"); continue; }
    const language = text(block.match(/<strong class="language">([\s\S]*?)<\/strong>/)?.[1]);
    if (!all && !/english/i.test(language)) { bump(stats.skipped, "not taught in English"); continue; }
    const slug = field(title, text(block.match(/class="major">([\s\S]*?)<\/p>/)?.[1]));
    if (!slug) { bump(stats.skipped, "field not recognised"); continue; }
    const url = new URL(href, KOREA_SITE).toString();
    const record = {
      type: "program", title, degreeLevel: level, fieldSlug: slug, countryIso2: "KR",
      source: { url, type: "government" },
      university: { name: resolve(school), countryIso2: "KR" },
      program: clean({ language }),
      requirements: [], deadlines: [],
    };
    items.push({ ref: `studyinkorea:${univ}:${course}:${major}`, record, uncertain: ["no_deadline"] });
    stats.mapped++;
  }
  return items;
}
