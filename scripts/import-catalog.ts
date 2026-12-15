import { readFileSync } from "node:fs";
import { importRecords } from "../src/catalog/bulk.js";

const file = process.argv[2];
if (!file) { console.error("Usage: npx tsx scripts/import-catalog.ts records.json"); process.exit(1); }

let db: any;
if (process.env.DEV_DB) {
  const { PGlite } = await import("@electric-sql/pglite");
  db = new PGlite(process.env.DEV_DB);
  const { migrate } = await import("../src/migrate.js");
  await migrate(db, new URL("../db/migrations", import.meta.url).pathname);
} else {
  const { connect } = await import("../src/pg.js");
  db = connect();
}

const rows = await importRecords(db, JSON.parse(readFileSync(file, "utf8")));
for (const r of rows) console.log(`${r.id ? "staged " + r.id : "skipped  "}  #${r.index + 1}  ${r.title || "(no title)"}${r.errors.length ? "\n    " + r.errors.join("\n    ") : ""}`);
const ok = rows.filter(r => r.id && !r.errors.length).length;
console.log(`\n${rows.length} records, ${ok} ready to publish, ${rows.length - ok} need fixing. Review them under Admin, then verify each field before activating.`);
process.exit(0);
