import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { visaFor } from "../src/visa/lookup.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const mk = async (iso: string) => {
  const c = (await q(`select id from countries where iso2 = $1`, [iso]))[0].id;
  const f = (await q(`select id from fields limit 1`))[0].id;
  const s = (await q(`insert into sources (url, source_type, tier, domain) values ($1,'university',1,'x.edu') returning id`, [`https://x.edu/${iso}`]))[0].id;
  const u = (await q(`insert into universities (slug, name, country_id) values ($1,$2,$3) returning id`, [`u-${iso}`, `Uni ${iso}`, c]))[0].id;
  return (await q(`insert into opportunities (type,title,university_id,country_id,field_id,degree_level,source_id,dedupe_key) values ('program',$1,$2,$3,$4,'master',$5,$6) returning id`, [`P ${iso}`, u, c, f, s, `k-${iso}`]))[0].id as number;
};

const at = await mk("AT"), de = await mk("DE"), ro = await mk("RO");
const funds = (r: any) => r.rules[0].items.filter((i: any) => i.kind === "funds");

const young = await visaFor(db, at, { age: 22, nationality: "NG" });
check("Austria under 24 gets the lower amount only", funds(young).length === 1 && funds(young)[0].amount === 722.58);
const older = await visaFor(db, at, { age: 24, nationality: "NG" });
check("Austria at 24 gets the higher amount only", funds(older).length === 1 && funds(older)[0].amount === 1308.39);
const noAge = await visaFor(db, at, { nationality: "NG" });
check("Austria without an age shows both and flags them", funds(noAge).length === 2 && funds(noAge).every((i: any) => i.needsInfo));

const de1 = await visaFor(db, de, { age: 25, nationality: "NG" });
check("Germany lists the student and applicant routes", funds(de1).map((i: any) => i.route).join() === "student,applicant");
check("Germany points a Nigerian user to the Lagos consulate", de1.offices[0].name.includes("Lagos") && de1.offices[0].website.startsWith("https://nigeria.diplo.de"));

const ro1 = await visaFor(db, ro, { age: 25, nationality: "NG" });
check("Romania has no invented funds figure", funds(ro1).length === 0 && ro1.rules[0].items.some((i: any) => i.kind === "note"));
check("Romania points a Nigerian user to the Abuja embassy", ro1.offices[0].city === "Abuja");

const gh = await visaFor(db, de, { age: 25, nationality: "GH" });
check("an origin without an office gets a fallback note", gh.offices.length === 0 && !!gh.officesNote);
check("every answer carries the disclaimer", [young, de1, ro1, gh].every(r => /not official fact/.test(r.disclaimer)));
check("every item has a source link", [young, de1, ro1].every(r => r.rules[0].items.every((i: any) => /^https?:\/\//.test(i.sourceUrl))));
check("rules start unverified", young.rules[0].verification === "needs_verification");

let missing = false;
try { await visaFor(db, 999999, {}); } catch { missing = true; }
check("unknown opportunity is rejected", missing);

console.log(`\n${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
