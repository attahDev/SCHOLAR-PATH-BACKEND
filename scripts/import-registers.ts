// Dry run for the official-register importers. Reads a register and prints what would be imported. Writes nothing.
//   npx tsx scripts/import-registers.ts cricos [path/to/cricos-courses.csv]
//   COLLEGE_SCORECARD_API_KEY=... npx tsx scripts/import-registers.ts scorecard [pages]
import { readFileSync } from "node:fs";
import { mapCricos, CRICOS_URL } from "../src/sources/registers/cricos.js";
import { mapScorecardSchool, fetchScorecardPage } from "../src/sources/registers/scorecard.js";

const [source, arg] = process.argv.slice(2);
const show = (stats: any, items: any[]) => {
  console.log(`\nrows read: ${stats.rows}\nlistings that would be created: ${stats.mapped}\nskipped:`);
  for (const [k, v] of Object.entries(stats.skipped).sort((a: any, b: any) => b[1] - a[1])) console.log(`  ${String(v).padStart(7)}  ${k}`);
  console.log("\nthree examples:"); for (const i of items.slice(0, 3)) console.log(JSON.stringify(i.record, null, 1));
};

if (source === "cricos") {
  const text = arg ? readFileSync(arg, "utf8") : await (await fetch(CRICOS_URL)).text();
  const { items, stats, headers } = mapCricos(text);
  console.log("columns found:", headers.join(" | "));
  show(stats, items);
} else if (source === "scorecard") {
  const key = process.env.COLLEGE_SCORECARD_API_KEY;
  if (!key) { console.error("Set COLLEGE_SCORECARD_API_KEY (free at https://api.data.gov/signup/)"); process.exit(1); }
  const stats = { rows: 0, mapped: 0, skipped: {} as Record<string, number> }, items: any[] = [];
  const pages = Number(arg ?? 2);
  for (let p = 0; p < pages; p++) { const { results } = await fetchScorecardPage(key, p); for (const s of results) items.push(...mapScorecardSchool(s, n => n, stats)); }
  if (!stats.rows) console.log("No programme lists came back. Check the field names in src/sources/registers/scorecard.ts.");
  show(stats, items);
} else { console.error("Usage: import-registers.ts cricos [file.csv] | scorecard [pages]"); process.exit(1); }
