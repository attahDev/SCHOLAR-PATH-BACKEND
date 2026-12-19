import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { parseCsv, readObjects } from "../src/sources/registers/csv.js";
import { asced, cip, allMappedSlugs, normName } from "../src/sources/registers/maps.js";
import { mapCricos } from "../src/sources/registers/cricos.js";
import { mapScorecardSchool } from "../src/sources/registers/scorecard.js";
import { runRegisters, isDue, registerStatus } from "../src/sources/registers/run.js";
import { autoPublishAll } from "../src/sources/auto.js";
import { validateStaged } from "../src/catalog/validate.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

// CSV
const t = parseCsv('\uFEFFName,Note\r\n"Smith, J","said ""hi"""\r\nPlain,x\r\n');
check("csv handles quotes, commas, CRLF and a BOM", t[0][0] === "Name" && t[1][0] === "Smith, J" && t[1][1] === 'said "hi"' && t[2][0] === "Plain");
check("csv header names are normalised", readObjects("Duration (Weeks),Tuition Fee\n52,$1\n").headers.join() === "duration weeks,tuition fee");

// Mappings
const slugs = new Set((await q(`select slug from fields`)).map(r => r.slug));
const unknown = allMappedSlugs().filter(s => !slugs.has(s));
check("every mapped field slug exists in the catalogue", unknown.length === 0, unknown.join());
check("narrow Australian field codes map", asced("0201 Computer Science") === "computer-science" && asced("0603 Nursing") === "nursing");
check("an unlisted narrow code falls back to its broad field", asced("0911 X") === "criminology" && asced("0222") === "computer-science");
check("US field codes map, with the family as fallback", cip("1101") === "computer-science" && cip("14.09") === "computer-engineering" && cip("5138") === "nursing" && cip("5199") === "medicine-health");
check("school names match across spellings", normName("The University of Sydney") === normName("University of Sydney") && normName("Texas A&M") === normName("Texas A and M"));

// CRICOS
const H = "CRICOS Provider Code,Institution Name,CRICOS Course Code,Course Name,Course Level,Foundation Studies,Field of Education 1 Narrow Field,Duration (Weeks),Tuition Fee,Expired";
const row = (...c: string[]) => c.map(x => (x.includes(",") ? `"${x}"` : x)).join(",");
const csv = [H,
  row("00026A", "The University of Sydney", "000001A", "Master of Information Technology", "Masters Degree (Coursework)", "No", "0201 Computer Science", "104", "$88,000.00", "No"),
  row("00026A", "The University of Sydney", "000002B", "Bachelor of Nursing", "Bachelor Degree", "No", "0603 Nursing", "156", "$0.00", "No"),
  row("00026A", "The University of Sydney", "000003C", "Master of Philosophy", "Masters Degree (Research)", "No", "0917 Philosophy and Religious Studies", "104", "", "No"),
  row("00026A", "The University of Sydney", "000004D", "Doctor of Philosophy", "Doctoral Degree", "No", "0101 Mathematical Sciences", "156", "", "No"),
  row("00026A", "The University of Sydney", "000005E", "Graduate Certificate in Data Science", "Graduate Certificate", "No", "0201 Computer Science", "26", "$20,000.00", "No"),
  row("00026A", "The University of Sydney", "000006F", "Diploma of Business", "Diploma", "No", "0803 Business and Management", "52", "$15,000.00", "No"),
  row("00026A", "The University of Sydney", "000007G", "Foundation Studies", "Bachelor Degree", "Yes", "0201 Computer Science", "52", "$15,000.00", "No"),
  row("00026A", "The University of Sydney", "000008H", "Old Course", "Bachelor Degree", "No", "0201 Computer Science", "156", "$50,000.00", "Yes"),
  row("00026A", "The University of Sydney", "000009J", "Bachelor of Arts / Bachelor of Laws", "Bachelor Degree", "No", "0909 Law", "260", "$90,000.00", "No"),
  row("00026A", "The University of Sydney", "000010K", "Bachelor of Magic", "Bachelor Degree", "No", "9999 Unknown", "156", "", "No"),
].join("\n");
const au = mapCricos(csv, n => (normName(n) === normName("University of Sydney") ? "University of Sydney" : n));
const byRef = Object.fromEntries(au.items.map(i => [i.ref, i]));
check("five course rows are kept", au.items.length === 5 && au.stats.mapped === 5, JSON.stringify(au.stats));
check("diplomas, pathways, expired and combined degrees are skipped", au.stats.skipped["level not imported: Diploma"] === 1 && au.stats.skipped["foundation or pathway course"] === 1 && au.stats.skipped["course has expired"] === 1 && au.stats.skipped["combined or double degree"] === 1, JSON.stringify(au.stats.skipped));
check("levels are mapped", byRef["cricos:000001A"].record.degreeLevel === "master" && byRef["cricos:000003C"].record.degreeLevel === "research" && byRef["cricos:000004D"].record.degreeLevel === "phd" && byRef["cricos:000005E"].record.degreeLevel === "other");
check("duration is converted to months", byRef["cricos:000001A"].record.program.durationMonths === 24 && byRef["cricos:000002B"].record.program.durationMonths === 36);
check("a plausible fee is kept as a total in AUD and flagged", byRef["cricos:000001A"].record.program.tuitionAmount === 88000 && byRef["cricos:000001A"].record.program.tuitionPeriod === "total" && byRef["cricos:000001A"].uncertain.includes("tuition"));
check("a zero fee is dropped", byRef["cricos:000002B"].record.program.tuitionAmount === undefined && !byRef["cricos:000002B"].uncertain.includes("tuition"));
check("the school name matches the one the catalogue already has", byRef["cricos:000001A"].record.university.name === "University of Sydney");
check("the source is the official course page", byRef["cricos:000001A"].record.source.url === "https://cricos.education.gov.au/Course/CourseDetails.aspx?CourseCode=000001A" && byRef["cricos:000001A"].record.source.type === "government");
check("an unknown field falls back to its broad field or is skipped", !!byRef["cricos:000010K"] === false && au.stats.skipped["field not recognised"] === 1);
let msg = ""; try { mapCricos("Foo,Bar\n1,2\n"); } catch (e: any) { msg = e.message; }
check("an unexpected file says which columns are missing", /Missing columns: cricos course code/.test(msg) && /Found: foo, bar/.test(msg), msg);

// Scorecard
const nested = { id: 100, school: { name: "Alpha State University", city: "Austin", school_url: "alpha.edu", ownership: 1 }, latest: { cost: { tuition: { out_of_state: 31000 } }, programs: { cip_4_digit: [
  { code: "1101", title: "Computer and Information Sciences, General.", credential: { level: 3, title: "Bachelor's Degree" } },
  { code: "1101", title: "Computer and Information Sciences, General.", credential: { level: 5, title: "Master's Degree" } },
  { code: "1101", title: "Computer and Information Sciences, General.", credential: { level: 5, title: "Master's Degree" } },
  { code: "1101", title: "Computer and Information Sciences, General.", credential: { level: 1, title: "Undergraduate Certificate" } },
  { code: "2603", title: "BOTANY/PLANT BIOLOGY", credential: { level: 6, title: "Doctoral Degree" } },
] } } };
const flat = { id: 200, "school.name": "Beta College", "school.ownership": 2, "latest.cost.tuition.out_of_state": 42000, "latest.programs.cip_4_digit": [{ code: "5138", title: "Registered Nursing", "credential.level": 3 }] };
const st = { rows: 0, mapped: 0, skipped: {} as Record<string, number> };
const us = mapScorecardSchool(nested, n => n, st), us2 = mapScorecardSchool(flat, n => n, st);
check("nested programme lists are read, repeats and certificates dropped", us.length === 3 && st.skipped["credential level not imported: Undergraduate Certificate"] === 1, JSON.stringify([us.map(u => u.ref), st.skipped]));
check("flat dotted keys are read too", us2.length === 1 && us2[0].record.fieldSlug === "nursing" && us2[0].record.university.name === "Beta College");
check("titles read naturally", us[0].record.title === "Bachelor's Degree in Computer and Information Sciences, General" && us[2].record.title === "Doctoral Degree in Botany/Plant Biology");
check("tuition is only given for bachelor's programmes", us[0].record.program.tuitionAmount === 31000 && us[0].record.program.tuitionPeriod === "year" && us[1].record.program.tuitionAmount === undefined);
check("the school website is made a full address", us[0].record.university.website === "https://alpha.edu/");
check("for-profit schools are skipped", mapScorecardSchool({ ...nested, school: { ...nested.school, ownership: 3 } }, n => n).length === 0);

// Every record the mappers can produce passes the catalogue's own validation
const sample = [...au.items, ...us, ...us2];
let invalid: string[] = [];
for (const m of sample) { const e = await validateStaged(db, m.record); if (e.length) invalid.push(m.ref + ": " + e.join("; ")); }
check("all mapped records pass validation", invalid.length === 0, invalid.join(" | "));

// Running the importer
const now = new Date("2026-12-19T00:00:00Z");
check("a source that never ran is due", isDue(undefined, now, true));
check("a source without its key is never due", !isDue(undefined, now, false));
check("a source imported last week is not due", !isDue({ completedAt: "2026-12-12T00:00:00Z" }, now, true));
check("a source imported 31 days ago is due", isDue({ completedAt: "2026-11-18T00:00:00Z" }, now, true));
check("a failed source waits a day before retrying", !isDue({ error: "x", attemptAt: "2026-12-18T20:00:00Z" }, now, true) && isDue({ error: "x", attemptAt: "2026-12-17T20:00:00Z" }, now, true));
check("an admin request makes a source due at once", isDue({ completedAt: "2026-12-18T00:00:00Z", requested: true }, now, true));

const aus = (await q(`select id from countries where iso2 = 'AU'`))[0].id;
await q(`insert into universities (slug, name, country_id) values ('university-of-sydney-au', 'University of Sydney', $1)`, [aus]);
delete process.env.COLLEGE_SCORECARD_API_KEY;
const r1 = await runRegisters(db, { now, fetchText: async () => csv });
check("without a key, the US import waits", r1.scorecard === "not due");
check("the Australian import stages its records", r1.cricos === "staged 5", JSON.stringify(r1));
const pend = await q(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'pending'`);
check("they wait in staging as imports", pend[0].n === 5);
check("a second run is not due", (await runRegisters(db, { now, fetchText: async () => csv })).cricos === "not due");

process.env.COLLEGE_SCORECARD_API_KEY = "test-key";
let calls = 0;
const fetchPage = async (_k: string, p: number) => { calls++; return { results: p === 0 ? [nested, flat] : [], total: 150 }; };
const r2 = await runRegisters(db, { now, fetchPage, sleep: async () => {} });
check("the US import walks every page and stages its records", r2.scorecard === "staged 4" && calls === 2, JSON.stringify([r2, calls]));
const status = await registerStatus(db);
check("the status shows each source and the queue", status.pending === 9 && status.sources.find(s => s.source === "cricos")?.last?.staged === 5);

// Publishing
const pub = await autoPublishAll(db, 60000);
check("imported records are published", pub.published === 9, JSON.stringify(pub));
const live = await q(`select o.title, o.status, u.name uni from opportunities o join universities u on u.id = o.university_id where o.title = 'Master of Information Technology'`);
check("they go live under the school the catalogue already had", live.length === 1 && live[0].status === "active" && live[0].uni === "University of Sydney");
check("no school was duplicated", (await q(`select count(*)::int n from universities where country_id = $1 and name ilike '%sydney%'`, [aus]))[0].n === 1);
const flags = await q(`select field_name, note from verification_records where note like '%To be confirmed%' order by field_name`);
check("a missing deadline is marked to be confirmed", flags.some(f => f.field_name === "deadline" && /register/.test(f.note)));
check("a register fee is marked to be confirmed", flags.some(f => f.field_name === "tuition"));
check("the listings show as needing confirmation", (await q(`select count(*)::int n from opportunities where verification_status = 'needs_verification'`))[0].n === 9);

// Next month: nothing is duplicated
const later = new Date("2027-01-25T00:00:00Z");
const r3 = await runRegisters(db, { now: later, fetchText: async () => csv });
check("a monthly re-import adds nothing that is already there", r3.cricos === "staged 0", JSON.stringify(r3));
check("and nothing is left waiting", (await q(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'pending'`))[0].n === 0);

console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
