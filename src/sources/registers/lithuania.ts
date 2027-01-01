import { createHash } from "node:crypto";
import { parseCsv, headerKey } from "./csv.js";
import { words, sentenceCase } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

export const AIKOS_URL = process.env.AIKOS_URL
  ?? "https://get.data.gov.lt/datasets/gov/nsa/smpkr/studiju_mokymu_programu_duomenys/StudijuPrograma/:format/csv";
const PAGE = "https://get.data.gov.lt/datasets/gov/nsa/smpkr/studiju_mokymu_programu_duomenys/StudijuPrograma";
const REQUIRED = ["prg pavad lt", "prg pavad en", "stud pakopa en", "prg isreg data", "prg reg inst lt", "prg reg inst en", "prg reg inst tipas"];

export const GROUPS: Record<string, string> = {
  "agriculture": "agriculture", "architecture and construction": "architecture", "arts": "fine-arts", "biological and related sciences": "biology",
  "business and administration": "business", "education": "education", "engineering and engineering trades": "engineering",
  "environment": "environmental-science", "forestry": "forestry", "health": "medicine-health", "humanities (except languages)": "arts-humanities",
  "hygiene and occupational health services": "public-health", "information and communication technologies (ict‘s)": "computer-science",
  "journalism and information": "communication-studies", "languages": "modern-languages", "law": "law", "manufacturing and processing": "industrial-engineering",
  "mathematics and statistics": "mathematics-statistics", "physical sciences": "physics", "social and behavioural sciences": "social-sciences",
  "welfare": "social-sciences",
};

const short = (s: string) => createHash("sha1").update(s).digest("hex").slice(0, 12);

export function mapLithuania(text: string, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats } {
  const all = parseCsv(text);
  const headers = (all[0] ?? []).map(headerKey);
  const missing = REQUIRED.filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`The Lithuanian file does not look as expected. Missing columns: ${missing.join(", ")}. Found: ${headers.slice(0, 40).join(", ")}`);
  const rows = all.slice(1).filter(r => r.some(x => x.trim())).map(r => Object.fromEntries(headers.map((h, i) => [h, (r[i] ?? "").trim()])) as Record<string, string>);
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const seen = new Map<string, Mapped>();
  for (const r of rows) {
    if (r["stud pakopa en"] !== "Second cycle studies") { bump(stats.skipped, "not a master's"); continue; }
    if (r["prg isreg data"]) { bump(stats.skipped, "no longer registered"); continue; }
    const uni = r["prg reg inst en"] || r["prg reg inst lt"], name = r["prg pavad en"] || r["prg pavad lt"];
    if (!uni || !name || !/Universitetas|Kolegija/.test(r["prg reg inst tipas"])) { bump(stats.skipped, "no school named"); continue; }
    const field = words(name) ?? GROUPS[(r["stud sritis en"] ?? "").toLowerCase()];
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }
    const ref = `aikos:${short(`${uni}|${name}`.toLowerCase())}`;
    if (seen.has(ref)) continue;
    const points = Number(r["prg apimtis kred"]);
    const record = {
      type: "program", title: `Master's in ${sentenceCase(name)}`, degreeLevel: "master", fieldSlug: field, countryIso2: "LT",
      source: { url: `${PAGE}#${ref.slice(6)}`, type: "government" },
      university: clean({ name: resolve(uni), countryIso2: "LT" }),
      program: clean({ durationMonths: points >= 60 && points <= 180 ? Math.round(points / 5) : undefined }),
      requirements: [], deadlines: [],
    };
    seen.set(ref, { ref, record, uncertain: ["no_deadline"] });
  }
  stats.mapped = seen.size;
  return { items: [...seen.values()], stats };
}
