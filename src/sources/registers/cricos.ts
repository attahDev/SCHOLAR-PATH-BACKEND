import { readObjects } from "./csv.js";
import { asced } from "./maps.js";
import { bump, clean, type Mapped, type MapStats, type ResolveUni } from "./types.js";

// Australia's official register of institutions and courses open to overseas students, published monthly on data.gov.au (CC BY 2.5 AU).
export const CRICOS_URL = process.env.CRICOS_COURSES_URL
  ?? "https://data.gov.au/data/dataset/e5ae7059-bfa8-4fa4-a5c0-c13cf3520193/resource/48cacf69-2082-415e-9595-f17d0c3a4af0/download/cricos-courses.csv";

const LEVEL: Record<string, string> = {
  "bachelor degree": "bachelor", "bachelor honours degree": "bachelor",
  "masters degree (coursework)": "master", "masters degree (extended)": "master", "masters degree (research)": "research",
  "doctoral degree": "phd", "graduate diploma": "other", "graduate certificate": "other",
};
const REQUIRED = ["cricos course code", "course name", "institution name", "course level"];
const COMBINED = /\bcombined\b|\bdouble degree\b|\/|\b(Bachelor|Master|Doctor)\b.*\b(Bachelor|Master|Doctor)\b/i;

export function mapCricos(text: string, resolve: ResolveUni = n => n): { items: Mapped[]; stats: MapStats; headers: string[] } {
  const { headers, rows } = readObjects(text);
  const missing = REQUIRED.filter(h => !headers.includes(h));
  if (missing.length) throw new Error(`The CRICOS file does not look as expected. Missing columns: ${missing.join(", ")}. Found: ${headers.slice(0, 30).join(", ")}`);
  const stats: MapStats = { rows: rows.length, mapped: 0, skipped: {} };
  const items: Mapped[] = [];
  for (const r of rows) {
    const code = r["cricos course code"], name = r["course name"], inst = r["institution name"], levelLabel = r["course level"];
    if (!code || !name || !inst) { bump(stats.skipped, "missing code, name or institution"); continue; }
    if (/^yes$/i.test(r["expired"] ?? "")) { bump(stats.skipped, "course has expired"); continue; }
    if (/^yes$/i.test(r["foundation studies"] ?? "")) { bump(stats.skipped, "foundation or pathway course"); continue; }
    const level = LEVEL[levelLabel.toLowerCase()];
    if (!level) { bump(stats.skipped, `level not imported: ${levelLabel || "(blank)"}`); continue; }
    if (COMBINED.test(name)) { bump(stats.skipped, "combined or double degree"); continue; }
    const field = asced(r["field of education 1 narrow field"] ?? "");
    if (!field) { bump(stats.skipped, "field not recognised"); continue; }

    const weeks = Number(r["duration weeks"]);
    const fee = Number(String(r["tuition fee"] ?? "").replace(/[^0-9.]/g, ""));
    const plausibleFee = Number.isFinite(fee) && fee >= 5000 && fee <= 500000; // the register is inconsistent: placeholders and zeros are common
    const record = {
      type: "program", title: name, degreeLevel: level, fieldSlug: field, countryIso2: "AU",
      source: { url: `https://cricos.education.gov.au/Course/CourseDetails.aspx?CourseCode=${encodeURIComponent(code)}`, type: "government" },
      university: { name: resolve(inst), countryIso2: "AU" },
      program: clean({
        durationMonths: Number.isFinite(weeks) && weeks > 0 ? Math.max(1, Math.round(weeks / 52 * 12)) : undefined,
        tuitionAmount: plausibleFee ? Math.round(fee) : undefined, tuitionCurrency: plausibleFee ? "AUD" : undefined, tuitionPeriod: plausibleFee ? "total" : undefined,
      }),
      requirements: [], deadlines: [],
    };
    items.push({ ref: `cricos:${code}`, record, uncertain: plausibleFee ? ["no_deadline", "tuition"] : ["no_deadline"] });
    stats.mapped++;
  }
  return { items, stats, headers };
}
