import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { detailsFor, keepText, pageText, pick } from "../src/catalog/details.js";

const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
let total = 0, failures = 0;
const check = (name: string, ok: boolean, extra = "") => { total++; if (!ok) failures++; console.log(`${ok ? "pass" : "FAIL"} ${name}${ok ? "" : "  " + extra}`); };

const html = `<nav>Menu junk</nav><h1>MSc Robotics</h1><p>${"This programme teaches robotics. ".repeat(20)}</p><h2>Fees</h2><p>Tuition is 12,000 EUR.</p><footer>Footer junk</footer>`;
const text = pageText(html);
check("menus and footers are dropped and headings marked", !text.includes("junk") && text.includes("## Fees"), text);
const long = `intro\n## News\n${"x".repeat(5000)}\n## Fees\nTuition 12000`;
check("useful sections are kept first", pick(long, 200).includes("Tuition 12000") && pick(long, 200).startsWith("intro"));

const country = (await db.query(`select id from countries where iso2='DE'`)).rows[0].id;
const field = (await db.query(`select id from fields limit 1`)).rows[0].id;
const source = (await db.query(`insert into sources (url, source_type, tier, domain) values ('https://uni.example/list','university',1,'uni.example') returning id`)).rows[0].id;
const uni = (await db.query(`insert into universities (name, slug, country_id) values ('Example University','example-university',$1) returning id`, [country])).rows[0].id;
const id = (await db.query(`insert into opportunities (university_id, type, title, country_id, field_id, degree_level, status, application_url, source_id, dedupe_key) values ($4,'program','MSc Robotics',$1,$2,'master','active','https://uni.example/robotics',$3,'robotics') returning id`, [country, field, source, uni])).rows[0].id;
let reads = 0, calls = 0;
const get = async () => { reads++; return html; };
const llm = { gen: async () => { calls++; return JSON.stringify({ relevant: true, sections: [{ heading: "Fees and funding", points: ["Tuition is 12,000 EUR", "A made up 99,999 EUR grant"] }] }); } };
const first = await detailsFor(db, llm, Number(id), get);
check("details are summarised and made up numbers dropped", first.status === "ready" && first.sections[0].points.length === 1, JSON.stringify(first));
const again = await detailsFor(db, llm, Number(id), get);
check("the saved copy is reused", again.status === "ready" && reads === 1 && calls === 1);
const later = await detailsFor(db, llm, Number(id), get, new Date(Date.now() + 40 * 864e5));
check("an unchanged page costs no AI call", later.status === "ready" && reads === 2 && calls === 1);

const other = (await db.query(`insert into opportunities (university_id, type, title, country_id, field_id, degree_level, status, application_url, source_id, dedupe_key) select university_id, type, 'MSc Saved', country_id, field_id, degree_level, status, 'https://uni.example/saved', source_id, 'saved' from opportunities where id = $1 returning id`, [id])).rows[0].id;
await keepText(db, "https://uni.example/saved", html);
const kept = await detailsFor(db, llm, Number(other), get);
check("text kept by the crawler is used without fetching again", kept.status === "ready" && reads === 2, JSON.stringify(kept));
console.log(`${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
