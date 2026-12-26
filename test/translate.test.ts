import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { translateTitles } from "../src/catalog/translate.js";

let total = 0, bad = 0;
const check = (name: string, ok: boolean, extra = "") => { total++; if (!ok) bad++; console.log(`${ok ? "pass" : "FAIL"} ${name} ${ok ? "" : extra}`); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (s: string, p: any[] = []) => (await db.query(s, p)).rows as any[];
const src = (await q(`insert into sources (url,source_type,tier,domain) values ('https://words.test','government',1,'words.test') returning id`))[0].id;
const uni = (await q(`insert into universities (slug,name,country_id) values ('words','Words',(select id from countries where iso2='FR')) returning id`))[0].id;
for (const [i, [title, iso]] of [["Droit privé", "FR"], ["Droit privé", "FR"], ["Law", "AU"]].entries())
  await q(`insert into opportunities (type,title,country_id,field_id,degree_level,trust_tier,dedupe_key,status,source_id,university_id)
    values ('program',$1,(select id from countries where iso2=$2),(select id from fields limit 1),'master','official',$3,'active',$4,$5)`, [title, iso, "w" + i, src, uni]);
let sent = "";
const n = await translateTitles(db, { gen: async (_s, text) => { sent = text; return JSON.stringify({ titles: ["Private law"] }); } }, 3);
const rows = await q(`select title, title_en from opportunities order by id`);
check("each title is translated once and English countries are skipped", n === 1 && sent === '["Droit privé"]', sent);
check("the English title sits beside the original", rows[0].title_en === "Private law" && rows[1].title_en === "Private law" && rows[0].title === "Droit privé" && rows[2].title_en === null, JSON.stringify(rows));
console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
