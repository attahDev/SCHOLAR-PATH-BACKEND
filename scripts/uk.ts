import { readFileSync, writeFileSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { fileURLToPath } from "node:url";
import { readObjects } from "../src/sources/registers/csv.js";

const dir = process.argv[2];
if (!dir) throw new Error("Usage: npx tsx scripts/uk.ts <unzipped Discover Uni folder>");
const read = (name: string) => readObjects(readFileSync(`${dir}/${name}.csv`, "utf8")).rows;

const unis = new Map<string, string>();
for (const r of read("INSTITUTION")) unis.set(`${r["pubukprn"]}|${r["ukprn"]}`, r["first trading name"] || r["legal name"]);
const awards = new Map(read("KISAIM").map(r => [r["kisaimcode"], r["kisaimlabel"]]));
const subjects = new Map<string, string>();
for (const r of read("SBJ")) { const k = `${r["pubukprn"]}|${r["kiscourseid"]}`; if (!subjects.has(k)) subjects.set(k, r["sbj"]); }

const out = new Map<string, string[]>();
for (const r of read("KISCOURSE").sort((a, b) => a["kismode"].localeCompare(b["kismode"]))) {
  if (r["kislevel"] !== "03") continue;
  const key = `${r["pubukprn"]}|${r["kiscourseid"]}`;
  if (out.has(key)) continue;
  const uni = unis.get(`${r["pubukprn"]}|${r["ukprn"]}`), title = r["title"] || r["titlew"];
  if (!uni || !title) continue;
  const years = r["kismode"] === "01" ? r["numstage"] : "";
  out.set(key, [key.replace("|", "-"), uni, awards.get(r["kisaimcode"]) ?? "", title, subjects.get(key) ?? "", r["crseurl"] || r["crseurlw"], years]);
}
const cell = (s: string) => `"${s.replace(/"/g, '""')}"`;
const text = [["ref", "uni", "award", "title", "subject", "url", "years"], ...out.values()].map(r => r.map(cell).join(",")).join("\n");
writeFileSync(fileURLToPath(new URL("../data/uk.csv.gz", import.meta.url)), gzipSync(text, { level: 9 }));
console.log(out.size);
