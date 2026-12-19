import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord } from "../src/catalog/staging.js";
import { autoPublish, labelSchools } from "../src/sources/auto.js";
import { extractRecord, notProgrammeReason } from "../src/sources/extract.js";
import { JUNK } from "../src/sources/watch.js";
import { countCalls, aiLeft, usageToday } from "../src/ai/usage.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

// Cheap page filter
const prog = "MSc Data Science. Tuition fees and admission requirements for the master degree. ".repeat(10);
check("a page with almost no text is not sent to the AI", notProgrammeReason("<p>hello</p>") !== null);
check("a news page without programme words is not sent to the AI", notProgrammeReason("Campus gardening club meets on Tuesdays and sells tomatoes to neighbours. ".repeat(12)) !== null);
check("a programme page is sent to the AI", notProgrammeReason(prog) === null);
check("a long page in another script is always sent to the AI", notProgrammeReason("برنامج الماجستير في علوم البيانات ".repeat(40)) === null);
check("a long page in another script is not judged by Latin keywords", notProgrammeReason("数据科学硕士课程学费与申请要求".repeat(60)) === null);

// Junk links
for (const [p, junk] of [["/news/2026/graduation", true], ["/en/events/open-day", true], ["/sestrena-el-programa-de-televisi-megawatt/", true], ["/masters/data-science", false], ["/study/programmes/msc-cs", false], ["/admission/master", false]] as const)
  check(`link ${p} ${junk ? "is skipped" : "is followed"}`, JUNK.test(p) === junk);

// A fee without its period is dropped, not blocking
const llm = (rec: any) => ({ gen: async () => JSON.stringify({ relevant: true, confidence: 0.9, record: rec }) });
const base = { type: "program", title: "MSc Psychotherapy", degreeLevel: "master", fieldSlug: "data-science", program: { durationMonths: 24, tuitionAmount: 1500 }, deadlines: [] };
const ex = await extractRecord(llm(base) as any, { url: "https://a.example.at/x", text: prog + " 1500", school: "A", countryIso2: "AT", sourceType: "university" }, ["data-science"]);
check("a fee with no period is dropped", ex.record.program.tuitionAmount === undefined && ex.record.program.durationMonths === 24);
check("dropping it costs no confidence", ex.confidence === 0.9 && ex.warnings.length === 0, JSON.stringify(ex));

// Uncertain values still publish, flagged to be confirmed
const rec = (title: string) => ({
  type: "program", title, degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Alpha Universität", countryIso2: "DE" },
  source: { url: `https://www.alpha.example.de/masters/${title.replace(/\W+/g, "-")}`, type: "university" },
  program: { durationMonths: 24, tuitionAmount: 1500, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] });
const unsure = await stageRecord(db, { origin: "scraper", extracted: rec("MSc Unsure"), confidence: 0.4, raw: { uncertain: ["tuition", "deadline"], baseConfidence: 0.9, warnings: ["x", "y"] } });
const vague = await stageRecord(db, { origin: "scraper", extracted: rec("MSc Vague"), confidence: 0.3, raw: { uncertain: [], baseConfidence: 0.4, warnings: [] } });
const r = await autoPublish(db);
const st = async (id: number) => (await q(`select status, opportunity_id from ingestion_staging where id = $1`, [id]))[0];
const u = await st(unsure.id);
check("a listing with unconfirmed details is published", u.status === "published" && r.published === 1, JSON.stringify([u, r]));
check("it is live", (await q(`select status from opportunities where id = $1`, [u.opportunity_id]))[0].status === "active");
const notes = await q(`select field_name from verification_records where note like '%To be confirmed%' order by field_name`);
check("the uncertain fields are flagged", notes.map(n => n.field_name).join() === "closes_on,tuition", JSON.stringify(notes));
check("the listing shows as needing confirmation", (await q(`select verification_status from opportunities where id = $1`, [u.opportunity_id]))[0].verification_status === "needs_verification");
check("a listing the AI was unsure about overall still waits", (await st(vague.id)).status === "pending");

// JSON mode returns an object, so school labels may arrive wrapped in one
const wrapped = await labelSchools({ gen: async () => JSON.stringify({ schools: [{ i: 0, state: "Bavaria", tier: 1 }] }) } as any, "DE", ["TU Munich"]);
check("school labels wrapped in an object are still read", wrapped.get(0)?.state === "Bavaria" && wrapped.get(0)?.tier === 1);
const bare = await labelSchools({ gen: async () => JSON.stringify([{ i: 0, state: "Hesse", tier: 2 }]) } as any, "DE", ["Uni Frankfurt"]);
check("school labels as a plain list are still read", bare.get(0)?.state === "Hesse");

// Daily budget
const counted = countCalls(db, { gen: async () => "ok" })!;
await counted.gen("s", "t"); await counted.gen("s", "t");
check("calls are counted", (await usageToday(db)) === 2);
check("the cap leaves what is unused", (await aiLeft(db, 10)) === 8);
check("a cap of 0 means no limit", (await aiLeft(db, 0)) > 1e9);
check("an exhausted cap leaves nothing", (await aiLeft(db, 2)) === 0);

console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
