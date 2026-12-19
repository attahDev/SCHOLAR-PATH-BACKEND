import { cip, sentenceCase } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

// US Department of Education College Scorecard. The API needs a free key from api.data.gov.
export const SCORECARD_URL = "https://api.data.gov/ed/collegescorecard/v1/schools";
export const SCORECARD_FIELDS = "id,school.name,school.city,school.state,school.school_url,school.ownership,latest.cost.tuition.out_of_state,latest.programs.cip_4_digit";

const LEVEL: Record<number, { level: string; word: string }> = {
  3: { level: "bachelor", word: "Bachelor's Degree" },
  5: { level: "master", word: "Master's Degree" },
  6: { level: "phd", word: "Doctoral Degree" },
  7: { level: "other", word: "Professional Degree" },
};

// The API may return nested objects or flat dotted keys, depending on the query. Accept both.
const pick = (o: any, path: string): any => {
  if (o == null) return undefined;
  if (path in o) return o[path];
  return path.split(".").reduce((x, k) => (x == null ? undefined : x[k]), o);
};
const url = (u: unknown) => { const s = String(u ?? "").trim(); if (!s) return undefined; try { return new URL(/^https?:/i.test(s) ? s : `https://${s}`).href; } catch { return undefined; } };

export function mapScorecardSchool(s: any, resolve: ResolveUni = n => n, stats?: MapStats): Mapped[] {
  const id = pick(s, "id"), name = pick(s, "school.name");
  if (!id || !name) { if (stats) bump(stats.skipped, "school without id or name"); return []; }
  if (pick(s, "school.ownership") === 3) { if (stats) bump(stats.skipped, "for-profit school"); return []; }
  const programs = pick(s, "latest.programs.cip_4_digit");
  if (!Array.isArray(programs)) { if (stats) bump(stats.skipped, "school has no programme list"); return []; }
  const tuition = Number(pick(s, "latest.cost.tuition.out_of_state"));
  const seen = new Set<string>(), out: Mapped[] = [];
  for (const p of programs) {
    if (stats) stats.rows++;
    const code = String(pick(p, "code") ?? "").replace(/\D/g, "").slice(0, 4);
    const level = Number(pick(p, "credential.level"));
    const meta = LEVEL[level];
    if (!meta) { if (stats) bump(stats.skipped, `credential level not imported: ${pick(p, "credential.title") ?? level}`); continue; }
    const field = cip(code);
    const cipTitle = sentenceCase(String(pick(p, "title") ?? ""));
    if (!field || !cipTitle) { if (stats) bump(stats.skipped, "field not recognised"); continue; }
    const key = `${code}:${level}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const ugTuition = meta.level === "bachelor" && Number.isFinite(tuition) && tuition >= 1000 && tuition <= 150000;
    const record = {
      type: "program", title: `${meta.word} in ${cipTitle}`, degreeLevel: meta.level, fieldSlug: field, countryIso2: "US",
      source: { url: `https://collegescorecard.ed.gov/school/?${id}`, type: "government" },
      university: clean({ name: resolve(String(name)), countryIso2: "US", city: pick(s, "school.city"), website: url(pick(s, "school.school_url")) }),
      program: ugTuition ? { tuitionAmount: Math.round(tuition), tuitionCurrency: "USD", tuitionPeriod: "year" } : {},
      requirements: [], deadlines: [],
    };
    out.push({ ref: `scorecard:${id}:${code}:${level}`, record, uncertain: ugTuition ? ["no_deadline", "tuition"] : ["no_deadline"] });
    if (stats) stats.mapped++;
  }
  return out;
}

export async function fetchScorecardPage(key: string, page: number, get: typeof fetch = fetch): Promise<{ results: any[]; total: number }> {
  const q = new URLSearchParams({ api_key: key, fields: SCORECARD_FIELDS, per_page: "100", page: String(page), sort: "id" });
  const res = await get(`${SCORECARD_URL}?${q}`, { signal: AbortSignal.timeout(60000) });
  if (res.status === 429) throw new Error("College Scorecard rate limit reached. It will retry tomorrow.");
  if (res.status === 403 || res.status === 401) throw new Error("College Scorecard rejected the API key. Check COLLEGE_SCORECARD_API_KEY.");
  if (!res.ok) throw new Error(`College Scorecard returned ${res.status}`);
  const d: any = await res.json();
  return { results: d.results ?? [], total: Number(d.metadata?.total ?? 0) };
}
