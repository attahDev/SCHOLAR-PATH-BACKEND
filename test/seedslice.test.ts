import { autoConfig } from "../src/sources/config.js";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { seedSlice, seedDue, autoRound } from "../src/sources/auto.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const list = ["DE", "AT", "RO", "NL", "SE"].flatMap(c => [1, 2].map(i => ({ name: `${c} School ${i}`, alpha_two_code: c, web_pages: [`https://s${i}.${c.toLowerCase()}.example/`] })));
const get = async () => list;
const countries = ["DE", "AT", "RO", "NL", "SE"];

check("seeding is due on a fresh database", await seedDue(db));
const a = await seedSlice(db, null, { get, countries, group: 2, budgetMs: 0 });
check("a slice does one group and stops when out of time", a.done === 2 && !a.finished && a.total === 5, JSON.stringify(a));
check("pages from that group are already in the watch list", (await q(`select count(distinct country_iso2)::int c from watch_pages where school is not null`))[0].c === 2);
check("seeding is still due while unfinished", await seedDue(db));
const b = await seedSlice(db, null, { get, countries, group: 2, budgetMs: 0 });
check("the next slice carries on from where it stopped", b.done === 4 && !b.finished, JSON.stringify(b));
const c = await seedSlice(db, null, { get, countries, group: 2, budgetMs: 0 });
check("the last slice finishes the cycle", c.done === 5 && c.finished, JSON.stringify(c));
check("seeding is not due once the cycle is complete", !(await seedDue(db)));
check("every country got schools", (await q(`select count(distinct country_iso2)::int c from watch_pages where school is not null`))[0].c === 5);
const again = await seedSlice(db, null, { get, countries, group: 2, budgetMs: 0 });
check("a finished cycle does no more work", again.added === 0 && again.finished);
check("it is due again after the refresh period", await seedDue(db, new Date(Date.now() + (autoConfig.schoolsEveryDays + 1) * 864e5)));

const r = await autoRound(db, null, { seed: false, minutes: 5 });
check("a round queues nothing without AI but still runs", r.queued === 0 && typeof r.discovered === "number");

console.log(`\n${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
