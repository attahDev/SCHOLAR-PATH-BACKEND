import { PGlite } from "@electric-sql/pglite";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { importRecords } from "../src/catalog/bulk.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const tpl = JSON.parse(readFileSync(fileURLToPath(new URL("../data/catalog-template.json", import.meta.url)), "utf8"));
const rows = await importRecords(db, tpl);
check("template records stage cleanly", rows.length === 2 && rows.every(r => r.id && r.errors.length === 0), JSON.stringify(rows));
check("staged records are pending imports", (await q(`select count(*)::int c from ingestion_staging where origin='import' and status='pending'`))[0].c === 2);
check("nothing is published by the import", (await q(`select count(*)::int c from opportunities`))[0].c === 0);

const mixed = await importRecords(db, [tpl[0], { type: "program" }, "nope", null, { ...tpl[1], fieldSlug: "made-up" }]);
check("a good record next to bad ones still stages", mixed[0].id !== null && mixed[0].errors.length === 0);
check("an incomplete record is staged with its errors", mixed[1].id !== null && mixed[1].errors.length > 0);
check("a non-record is skipped with a reason", mixed[2].id === null && mixed[2].errors.length === 1 && mixed[3].id === null);
check("an unknown field is reported", mixed[4].errors.some(e => /fieldSlug/.test(e)));
check("a file that is not a list is refused", (await importRecords(db, { a: 1 }))[0].errors[0].includes("list"));
check("an empty list does nothing", (await importRecords(db, [])).length === 0);

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
