import { parseCsv, headerKey } from "./csv.js";
import { sentenceCase } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

const SET = "414275c0-2056-4a12-b1a6-b525b74850d5";
const PORTAL = "https://dadosabertos.capes.gov.br";
const PAGE = `${PORTAL}/dataset/${SET}`;
const REQUIRED = ["an base", "nm entidade ensino", "nm programa ies", "nm area avaliacao", "nm grau programa"];

export const AREAS: Array<[RegExp, string]> = [
  [/COMPUTA/, "computer-science"], [/ADMINISTRA/, "business-administration"], [/ECONOMIA/, "economics"], [/DIREITO/, "law"],
  [/EDUCACAO FISICA/, "sports-science-general"], [/EDUCA|ENSINO/, "education"], [/ENFERMAGEM/, "nursing"], [/MEDICINA VETERINARIA/, "animal-science"],
  [/MEDICINA/, "medicine-health"], [/SAUDE COLETIVA/, "public-health"], [/NUTRICAO/, "nutrition"], [/ODONTOLOGIA/, "dentistry"], [/FARMACIA/, "pharmacy"],
  [/ENGENHARIAS I$/, "civil-engineering"], [/ENGENHARIAS II$/, "chemical-engineering"], [/ENGENHARIAS III$/, "mechanical-engineering"],
  [/ENGENHARIAS IV$/, "electrical-engineering"], [/MATEMATICA|ESTATISTICA/, "mathematics-statistics"], [/ASTRONOMIA|FISICA/, "physics"],
  [/QUIMICA/, "chemistry"], [/CIENCIAS BIOLOGICAS|BIODIVERSIDADE/, "biology"], [/GEOCIENCIAS/, "earth-science"], [/CIENCIAS AGRARIAS/, "agriculture"],
  [/ALIMENTOS/, "food-science"], [/ZOOTECNIA/, "animal-science"], [/AMBIENTAIS/, "environmental-science"], [/ARQUITETURA/, "architecture"],
  [/ARTES/, "fine-arts"], [/LINGUISTICA|LETRAS/, "linguistics"], [/HISTORIA/, "history"], [/FILOSOFIA/, "philosophy"],
  [/TEOLOGIA|RELIGIAO/, "theology"], [/GEOGRAFIA/, "geography"], [/SOCIOLOGIA/, "sociology"], [/ANTROPOLOGIA|ARQUEOLOGIA/, "anthropology"],
  [/CIENCIA POLITICA|RELACOES INTERNACIONAIS/, "political-science"], [/PSICOLOGIA/, "psychology"], [/COMUNICACAO/, "communication-studies"],
  [/SERVICO SOCIAL/, "social-sciences"], [/PLANEJAMENTO URBANO/, "geography"], [/MATERIAIS/, "materials-engineering"],
  [/BIOTECNOLOGIA/, "biology"], [/INTERDISCIPLINAR/, "social-sciences"],
];

const plain = (s: string) => s.normalize("NFD").replace(/\p{M}/gu, "").toUpperCase().trim();

export async function fetchCapes(get: typeof fetch = fetch): Promise<string> {
  const meta = await get(`${PORTAL}/api/3/action/package_show?id=${SET}`, { signal: AbortSignal.timeout(60000) });
  if (!meta.ok) throw new Error(`CAPES catalogue request failed (${meta.status})`);
  const files = ((await meta.json()) as any).result.resources.filter((r: any) => /csv/i.test(r.format)).sort((a: any, b: any) => String(b.url).localeCompare(String(a.url)));
  if (!files.length) throw new Error("CAPES lists no CSV file for its programmes");
  const file = await get(files[0].url, { signal: AbortSignal.timeout(180000) });
  if (!file.ok) throw new Error(`CAPES download failed (${file.status})`);
  const bytes = await file.arrayBuffer();
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); }
  catch { return new TextDecoder("latin1").decode(bytes); }
}

export function mapCapes(text: string, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const first = text.slice(0, text.indexOf("\n"));
  const all = parseCsv(text, first.split(";").length > first.split(",").length ? ";" : ",");
  const headers = (all[0] ?? []).map(headerKey);
  const missing = REQUIRED.filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`The CAPES file does not look as expected. Missing columns: ${missing.join(", ")}. Found: ${headers.slice(0, 40).join(", ")}`);
  const rows = all.slice(1).filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()])) as Record<string, string>);
  const latest = rows.reduce((m, r) => (r["an base"] > m ? r["an base"] : m), "");
  const now = rows.filter(r => r["an base"] === latest);
  const stats: MapStats = { rows: now.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of now) {
    const uni = r["nm entidade ensino"], name = r["nm programa ies"], code = r["cd programa ies"] || `${r["sg entidade ensino"]}-${name}`;
    if (!uni || !name) { bump(stats.skipped, "missing name or institution"); continue; }
    if (!/MESTRADO/.test(plain(r["nm grau programa"]))) { bump(stats.skipped, "no master's"); continue; }
    if (/DESATIVA/.test(plain(r["ds situacao programa"] ?? ""))) { bump(stats.skipped, "closed"); continue; }
    const area = plain(r["nm area avaliacao"]);
    const field = AREAS.find(([re]) => re.test(area))?.[1];
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ref = `capes:${code}`;
    if (seen.has(ref)) continue;
    const city = r["nm municipio programa ies"];
    const record = {
      type: "program", title: `Mestrado em ${sentenceCase(name)}`, degreeLevel: "master", fieldSlug: field, countryIso2: "BR",
      source: { url: `${PAGE}#${encodeURIComponent(code)}`, type: "government" },
      university: clean({ name: resolve(sentenceCase(uni)), countryIso2: "BR", city: city ? sentenceCase(city) : undefined }),
      program: { durationMonths: 24, language: "Portuguese" }, requirements: [], deadlines: [],
    };
    seen.set(ref, { ref, record, uncertain: ["no_deadline"] });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}
