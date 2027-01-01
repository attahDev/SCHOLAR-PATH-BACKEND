import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { parseCsv, readObjects } from "../src/sources/registers/csv.js";
import { asced, cip, allMappedSlugs, normName } from "../src/sources/registers/maps.js";
import { mapCricos } from "../src/sources/registers/cricos.js";
import { mapSusa, readSusa } from "../src/sources/registers/sweden.js";
import { mapKonfo, readKonfo } from "../src/sources/registers/finland.js";
import { mapWahl, readWahl } from "../src/sources/registers/austria.js";
import { mapDbh } from "../src/sources/registers/norway.js";
import { mapCapes, AREAS } from "../src/sources/registers/brazil.js";
import { mapLithuania, GROUPS } from "../src/sources/registers/lithuania.js";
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
check("levels are mapped", byRef["cricos:000001A"].record.degreeLevel === "master" && byRef["cricos:000003C"].record.degreeLevel === "master" && byRef["cricos:000004D"].record.degreeLevel === "phd" && byRef["cricos:000005E"].record.degreeLevel === "other");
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
const flat = { id: 200, "school.name": "Beta College", "school.ownership": 2, "latest.cost.tuition.out_of_state": 42000, "latest.programs.cip_4_digit": [{ code: "5138", title: "Registered Nursing", "credential.level": 5 }] };
const st = { rows: 0, mapped: 0, skipped: {} as Record<string, number> };
const us = mapScorecardSchool(nested, n => n, st), us2 = mapScorecardSchool(flat, n => n, st);
check("nested programme lists are read, repeats and certificates dropped", us.length === 2 && st.skipped["credential level not imported: Undergraduate Certificate"] === 1, JSON.stringify([us.map(u => u.ref), st.skipped]));
check("flat dotted keys are read too", us2.length === 1 && us2[0].record.fieldSlug === "nursing" && us2[0].record.university.name === "Beta College");
check("titles read naturally", us[0].record.title === "Master's Degree in Computer and Information Sciences, General" && us[1].record.title === "Doctoral Degree in Botany/Plant Biology");
check("only master's and PhD courses are taken", us.every((m: any) => ["master", "phd"].includes(m.record.degreeLevel)));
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
const off = async (): Promise<string> => { throw new Error("off"); };
const r1 = await runRegisters(db, { fetchHtml: off, fetchForm: off, now, fetchText: async () => csv });
check("without a key, the US import waits", r1.scorecard === "not due");
check("the Australian import stages its records", r1.cricos === "staged 5", JSON.stringify(r1));
const pend = await q(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'pending'`);
check("they wait in staging as imports", pend[0].n === 5);
check("a second run is not due", (await runRegisters(db, { fetchHtml: off, fetchForm: off, now, fetchText: async () => csv })).cricos === "not due");

process.env.COLLEGE_SCORECARD_API_KEY = "test-key";
let calls = 0;
const fetchPage = async (_k: string, p: number) => { calls++; return { results: p === 0 ? [nested, flat] : [], total: 150 }; };
const r2 = await runRegisters(db, { fetchHtml: off, fetchForm: off, now, fetchPage, sleep: async () => {} });
check("the US import walks every page and stages its records", r2.scorecard === "staged 3" && calls === 2, JSON.stringify([r2, calls]));
const status = await registerStatus(db);
check("the status shows each source and the queue", status.pending === 8 && status.sources.find(s => s.source === "cricos")?.last?.staged === 5);

// Publishing
const pub = await autoPublishAll(db, 60000);
check("imported records are published", pub.published === 8, JSON.stringify(pub));
const live = await q(`select o.title, o.status, u.name uni from opportunities o join universities u on u.id = o.university_id where o.title = 'Master of Information Technology'`);
check("they go live under the school the catalogue already had", live.length === 1 && live[0].status === "active" && live[0].uni === "University of Sydney");
check("no school was duplicated", (await q(`select count(*)::int n from universities where country_id = $1 and name ilike '%sydney%'`, [aus]))[0].n === 1);
const flags = await q(`select field_name, note from verification_records where note like '%To be confirmed%' order by field_name`);
check("a missing deadline is marked to be confirmed", flags.some(f => f.field_name === "deadline" && /register/.test(f.note)));
check("a register fee is marked to be confirmed", flags.some(f => f.field_name === "tuition"));
check("the listings show as needing confirmation", (await q(`select count(*)::int n from opportunities where verification_status = 'needs_verification'`))[0].n === 8);

// Next month: nothing is duplicated
const later = new Date(Date.now() + 40 * 864e5);
const r3 = await runRegisters(db, { fetchHtml: off, fetchForm: off, now: later, fetchText: async () => csv });
check("a monthly re-import adds nothing that is already there", r3.cricos === "staged 0", JSON.stringify(r3));
check("and nothing is left waiting", (await q(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'pending'`))[0].n === 0);

// Later months: changed values are updated, vanished courses are retired, and a broken download cannot wipe the catalogue
const oppOf = async (ref: string) => (await q(`select opportunity_id id from ingestion_staging where external_ref = $1`, [ref]))[0].id;
const id1 = await oppOf("cricos:000001A"), id2 = await oppOf("cricos:000002B"), id4 = await oppOf("cricos:000004D");
await q(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ('opportunity', $1, 'tuition', 'verified', 'checked by an admin')`, [id1]);
const csv2 = csv
  .split("\n")
  .map(l => l.startsWith("00026A,The University of Sydney,000001A") ? l.replace(",104,", ",130,").replace("$88,000.00", "$90,000.00") : l)
  .map(l => l.includes(",000002B,") ? l.replace("$0.00", '"$60,000.00"') : l)
  .filter(l => !l.includes(",000004D,")).join("\n");
const r4 = await runRegisters(db, { fetchHtml: off, fetchForm: off, now: new Date("2028-01-01T00:00:00Z"), fetchText: async () => csv2 });
const reg = (await registerStatus(db)).sources.find(x => x.source === "cricos")!.last!;
check("the second import reports what it changed", r4.cricos === "staged 0" && reg.updated === 2 && reg.retired === 1, JSON.stringify(reg));
const pd1 = (await q(`select duration_months, tuition_amount::float8 ta from program_details where opportunity_id = $1`, [id1]))[0];
check("a changed length is updated", pd1.duration_months === 30);
check("a fee an admin has verified is not overwritten", pd1.ta === 88000);
const pd2 = (await q(`select tuition_amount::float8 ta, tuition_currency tc from program_details where opportunity_id = $1`, [id2]))[0];
check("a newly published fee is added", pd2.ta === 60000 && pd2.tc === "AUD");
check("a changed fee is marked to be confirmed again", (await q(`select 1 from current_verification where entity_type = 'opportunity' and entity_id = $1 and field_name = 'tuition' and status = 'needs_verification'`, [id2])).length === 1);
check("a course that left the register is archived", (await q(`select status from opportunities where id = $1`, [id4]))[0].status === "archived");
check("the archiving is recorded", (await q(`select 1 from audit_log where entity = 'opportunity' and entity_id = $1 and change::text like '%official register%'`, [String(id4)])).length === 1);

const truncated = [H, ...csv2.split("\n").slice(1, 3)].join("\n");
const r5 = await runRegisters(db, { fetchHtml: off, fetchForm: off, now: new Date("2029-01-01T00:00:00Z"), fetchText: async () => truncated });
const reg5 = (await registerStatus(db)).sources.find(x => x.source === "cricos")!.last!;
check("a download with far fewer courses retires nothing", reg5.retired === 0 && /far fewer/.test(reg5.retireNote ?? ""), JSON.stringify(reg5));
check("the other courses stay live", (await q(`select count(*)::int n from opportunities where id = any($1::int[]) and status = 'active'`, [[id1, id2]]))[0].n === 2);

const words2 = (swe: string, eng: string) => ({ strings: [{ lang: "swe", value: swe }, { lang: "eng", value: eng }] });
const pages: Record<string, any[]> = {
  educationInfos: [
    { id: "i1", content: { title: words2("Masterprogram i datavetenskap", "Master's Programme in Computer Science"), configuration: { code: "program" }, credits: { credits: 120 } } },
    { id: "i2", content: { title: words2("Masterkurs", "Master course"), configuration: { code: "kurs" }, credits: { credits: 8 } } },
  ],
  educationProviders: [{ id: "p1", content: { name: words2("Uppsala universitet", "Uppsala University") } }],
  educationEvents: [
    { content: { education: "i1", providers: ["p1"], execution: { start: "2027-08-30" }, application: { last: "2027-01-15" }, languageOfInstructions: ["eng"], locations: [{ town: "Uppsala" }] } },
    { content: { education: "i1", providers: ["p1"], execution: { start: "2020-08-30" } } },
    { content: { education: "i2", providers: ["p1"], execution: { start: "2027-08-30" } } },
  ],
};
const se = mapSusa(await readSusa(async kind => ({ items: pages[kind], pages: 1 })), n => n, new Date("2026-12-25"));
const fi = mapKonfo(await readKonfo(async () => ({ total: 1, hits: [{ nimi: { fi: "Tietojenkäsittelytiede" }, opintojenLaajuusNumero: 120, toteutukset: [{ toteutusOid: "1.2.3", toteutusNimi: { en: "Master's Programme in Computer Science" }, oppilaitosNimi: { fi: "Helsingin yliopisto", en: "University of Helsinki" } }] }] }))).items;
check("Finnish programmes are read", fi.length === 1 && fi[0].record.degreeLevel === "master" && fi[0].record.university.name === "University of Helsinki" && fi[0].record.program.durationMonths === 24, JSON.stringify(fi));
const card = (name: string, uni: string, kind: string, slug: string) => `<h2>${name}</h2><p>${uni}</p><p><strong>${kind} &raquo; Wien</strong></p><a href="/studien/ingenieurwissenschaften/${slug}.de.html">Mehr</a>`;
const listing = `<h2>Filterkriterien</h2><select><option>Universit&auml;t Wien</option></select>${card("Informatik", "Universit&#228;t Salzburg", "Masterstudium", "36-informatik")}${card("Architektur", "Universit&#228;t Innsbruck", "Bachelorstudium", "60-architektur")}${card("Recht", "Universit&#228;t Wien", "Universit&auml;tslehrgang", "7-recht")}`;
const at = mapWahl(await readWahl(async () => listing)).items;
check("Austrian listings are read without doctorates or short courses", at.length === 2 && at[0].record.title === "Master's in Informatik" && at[0].record.fieldSlug === "computer-science", JSON.stringify(at));
const dbhRow = (code: string, name: string, level: string, to: string) => ({ Institusjonskode: "1110", Institusjonsnavn: "Universitetet i Oslo", Studieprogramkode: code, Studieprogramnavn: name, "Nivåkode": level, Studiepoeng: "120", "NUS-kode": "755401", "Engelsk navn": "", "Tilbys til": to });
const no = mapDbh([dbhRow("A", "Informatikk", "M2", "99999"), dbhRow("B", "Gammel", "M2", "20203"), dbhRow("C", "Kurs", "LN", "")], n => n, 2026).items;
check("Norwegian programmes that are still open are read", no.length === 1 && no[0].record.title === "Master's in Informatikk" && no[0].record.fieldSlug === "computer-science" && no[0].record.program.durationMonths === 24, JSON.stringify(no));
check("Swedish master's programmes are kept and courses left out", se.items.length === 1, JSON.stringify(se.stats));
const one = se.items[0].record;
check("they carry the school, language and next deadline", one.university.name === "Uppsala University" && one.program.language === "English" && one.program.durationMonths === 24 && one.deadlines[0].closesOn === "2027-01-15" && one.fieldSlug === "computer-science", JSON.stringify(one));

const taiwan = "<span class=\"numOfResults\">3</span>\n<div class=\"item pb-5 row gx-0\">\n\t<div class=\"school-info col\">\n\t\t<div class=\"typename\">National Yang Ming Chiao Tung University</div>\n\t\t<div class=\"title\" data-id=\"3004\" data-code=\"07193079\">229 Institute of Imaging and Biomedical Photonics</div>\n\t\t<div class=\"level pt-2\">\n\t\t\t<u>Engineering, manufacturing and construction</u>\n\t\t\t<u>Master</u>\n\n\t\t\t\n\t\t\t\n\t\t\t\n\t\t</div>\n\t\t<div class=\"pt-3 pb-4\">\n\t\t\t<span class=\"bages\">\n\t\t\t\t\t\t\t\t<span class=\"school-tag\"><i class=\"bi bi-geo\"></i>Northern Taiwan</span>\n\t\t\t\t\n\t\t\t\t\t\t\t\t<span class=\"school-tag\"><i class=\"bi bi-translate\"></i>Taught in Chinese</span>\n\t\t\t\t\n\t\t\t\t\t\t\t\t<span class=\"badge\">National University</span>\n\t\t\t\t\t\t\t</span>\n\t\t</div>\n\t\t<div class=\"school-btn px-0 col-12 pb-3\">\n\t\t\t\t\t\t<a class=\"focus-button onw btn btn-details\" href=\"https://cop.nycu.edu.tw/en/index.html\" target=\"_blank\" rel=\"noreferrer noopener\" name=\"National Yang Ming Chiao Tung University\" title=\"229 Institute of Imaging and Biomedical Photonics website\">\n\t\t\t\t<span>WEBSITE</span>\n\t\t\t\t<i class=\"bi bi-box-arrow-up-right\"></i>\n\t\t\t</a>\n\t\t\t\t\t\t\t\t\t<a class=\"focus-button mailto btn btn-details\" href=\"https://www.studyintaiwan.org/how-to-apply/program?p=1#\" name=\"National Yang Ming Chiao Tung University\" title=\"229 Institute of Imaging and Biomedical Photonics email\">\n\t\t\t\t<span>CONTACT</span>\n\t\t\t\t<i class=\"bi bi-envelope text-green-b\"></i>\n\t\t\t</a>\n\t\t\t\t\t</div>\n\t</div>\n</div>\n<div class=\"item pb-5 row gx-0\">\n\t<div class=\"school-info col\">\n\t\t<div class=\"typename\">National Yang Ming Chiao Tung University</div>\n\t\t<div class=\"title\" data-id=\"2534\" data-code=\"99999096\">Arete Honors Program</div>\n\t\t<div class=\"level pt-2\">\n\t\t\t<u>Others</u>\n\t\t\t<u>Bachelor</u>\n\n\t\t\t\n\t\t\t\n\t\t\t\n\t\t</div>\n\t\t<div class=\"pt-3 pb-4\">\n\t\t\t<span class=\"bages\">\n\t\t\t\t\t\t\t\t<span class=\"school-tag\"><i class=\"bi bi-geo\"></i>Northern Taiwan</span>\n\t\t\t\t\n\t\t\t\t\t\t\t\t<span class=\"school-tag\"><i class=\"bi bi-translate\"></i>Taught in Chinese</span>\n\t\t\t\t\n\t\t\t\t\t\t\t\t<span class=\"badge\">National University</span>\n\t\t\t\t\t\t\t</span>\n\t\t</div>\n\t\t<div class=\"school-btn px-0 col-12 pb-3\">\n\t\t\t\t\t\t<a class=\"focus-button onw btn btn-details\" href=\"https://aretehp.nycu.edu.tw/\" target=\"_blank\" rel=\"noreferrer noopener\" name=\"National Yang Ming Chiao Tung University\" title=\"Arete Honors Program website\">\n\t\t\t\t<span>WEBSITE</span>\n\t\t\t\t<i class=\"bi bi-box-arrow-up-right\"></i>\n\t\t\t</a>\n\t\t\t\t\t\t\t\t\t<a class=\"focus-button mailto btn btn-details\" href=\"https://www.studyintaiwan.org/how-to-apply/program?p=1#\" name=\"National Yang Ming Chiao Tung University\" title=\"Arete Honors Program email\">\n\t\t\t\t<span>CONTACT</span>\n\t\t\t\t<i class=\"bi bi-envelope text-green-b\"></i>\n\t\t\t</a>\n\t\t\t\t\t</div>\n\t</div>\n</div>\n<div class=\"item pb-5 row gx-0\">\n\t<div class=\"school-info col\">\n\t\t<div class=\"typename\">National Chung Hsing University</div>\n\t\t<div class=\"title\" data-id=\"350\" data-code=\"05121031\">Bachelor Program in Biotechnology</div>\n\t\t<div class=\"level pt-2\">\n\t\t\t<u>Natural sciences, mathematics and statistics</u>\n\t\t\t<u>Bachelor</u>\n\n\t\t\t\t\t\t<u><a href=\"https://www.studyintaiwan.org/how-to-apply/scholarship?q=c2NoPU5DSFUtMDAwNi0zNTA\" title=\"Bachelor Program in Biotechnology\">Scholarship : 1</a></u>\n\t\t\t\n\t\t\t\n\t\t\t\n\t\t</div>\n\t\t<div class=\"pt-3 pb-4\">\n\t\t\t<span class=\"bages\">\n\t\t\t\t\t\t\t\t<span class=\"school-tag\"><i class=\"bi bi-geo\"></i>Central Taiwan</span>\n\t\t\t\t\n\t\t\t\t\n\t\t\t\t\t\t\t\t<span class=\"badge\">National University</span>\n\t\t\t\t\t\t\t</span>\n\t\t</div>\n\t\t<div class=\"school-btn px-0 col-12 pb-3\">\n\t\t\t\t\t\t<a class=\"focus-button onw btn btn-details\" href=\"http://bpbiot.nchu.edu.tw/\" target=\"_blank\" rel=\"noreferrer noopener\" name=\"National Chung Hsing University\" title=\"Bachelor Program in Biotechnology website\">\n\t\t\t\t<span>WEBSITE</span>\n\t\t\t\t<i class=\"bi bi-box-arrow-up-right\"></i>\n\t\t\t</a>\n\t\t\t\t\t\t\t\t\t<a class=\"focus-button mailto btn btn-details\" href=\"https://www.studyintaiwan.org/how-to-apply/program?p=1#\" name=\"National Chung Hsing University\" title=\"Bachelor Program in Biotechnology email\">\n\t\t\t\t<span>CONTACT</span>\n\t\t\t\t<i class=\"bi bi-envelope text-green-b\"></i>\n\t\t\t</a>\n\t\t\t\t\t</div>\n\t</div>\n</div>\n";
await runRegisters(db, { only: "studyintaiwan", now: new Date("2030-01-01T00:00:00Z"), fetchHtml: async () => taiwan });
const tw = (await q(`select extracted x from ingestion_staging where external_ref like 'studyintaiwan:%' order by id`)).map(r => r.x);
check("Taiwan programmes are read from the list page", tw.length === 2 && tw[0].title === "Institute of Imaging and Biomedical Photonics" && tw[0].degreeLevel === "master" && tw[0].applicationUrl === "https://cop.nycu.edu.tw/en/index.html" && tw[1].fieldSlug === "biochemistry", JSON.stringify(tw));
const twp = await autoPublishAll(db, 60000);
check("Taiwan programmes publish", twp.published >= 2, JSON.stringify(twp));
const korea = "<span class=\"total\">3</span><div class=\"card-title-item\"><a href=\"/ko/search/universityInfo.do?tab=univ-departments&amp;univCd=100400&amp;courseCd=08001&amp;majorCd=74863\"><span class=\"title\">Department of Computer Science and Engineering<p></p><p class=\"major\">Engineering</p></span></a><strong class=\"notranslate\">Pohang University of Science and Technology (POSTECH)</strong><strong class=\"language\">ENGLISH (Above 90%)</strong></div><div class=\"card-title-item\"><a href=\"/ko/search/universityInfo.do?tab=univ-departments&amp;univCd=100400&amp;courseCd=08002&amp;majorCd=77353\"><span class=\"title\">Graduate Institute of Ferrous &amp; Eco Materials Technology<p></p><p class=\"major\">Engineering</p></span></a><strong class=\"notranslate\">Pohang University of Science and Technology (POSTECH)</strong><strong class=\"language\">ENGLISH (75%~90%)</strong></div><div class=\"card-title-item\"><a href=\"/ko/search/universityInfo.do?tab=univ-departments&amp;univCd=100400&amp;courseCd=08006&amp;majorCd=1\"><span class=\"title\">Korean Course<p></p><p class=\"major\">Engineering</p></span></a><strong class=\"notranslate\">Pohang University of Science and Technology (POSTECH)</strong><strong class=\"language\">ENGLISH (Above 90%)</strong></div>";
let sent = "";
await runRegisters(db, { only: "studyinkorea", now: new Date("2030-01-01T00:00:00Z"), fetchForm: async (_u, f) => { sent = f; return korea; } });
const kr = (await q(`select extracted x from ingestion_staging where external_ref like 'studyinkorea:%' order by id`)).map(r => r.x);
check("Korean courses are read from the search results", kr.length === 2 && kr[0].fieldSlug === "computer-science" && kr[0].degreeLevel === "bachelor" && kr[1].fieldSlug === "engineering" && kr[1].title.includes("Ferrous & Eco") && kr[1].source.url.includes("univCd=100400&courseCd=08002"), JSON.stringify(kr));
check("only courses in English are asked for", new URLSearchParams(sent).get("englDvr")!.includes("Above 90%") && new URLSearchParams(sent).get("menu") === "학과");
const krp = await autoPublishAll(db, 60000);
check("Korean courses publish", krp.published >= 2, JSON.stringify(krp));
const br = mapCapes(`AN_BASE;SG_ENTIDADE_ENSINO;NM_ENTIDADE_ENSINO;CD_PROGRAMA_IES;NM_PROGRAMA_IES;NM_AREA_AVALIACAO;NM_GRAU_PROGRAMA;DS_SITUACAO_PROGRAMA;NM_MUNICIPIO_PROGRAMA_IES
2023;USP;UNIVERSIDADE DE SAO PAULO;1;ANTIGO;CIÊNCIA DA COMPUTAÇÃO;MESTRADO;EM FUNCIONAMENTO;X
2024;USP;UNIVERSIDADE DE SAO PAULO;2;COMPUTACAO;CIÊNCIA DA COMPUTAÇÃO;MESTRADO/DOUTORADO;EM FUNCIONAMENTO;SAO PAULO
2024;USP;UNIVERSIDADE DE SAO PAULO;3;DIREITO;DIREITO;DOUTORADO;EM FUNCIONAMENTO;SAO PAULO
2024;USP;UNIVERSIDADE DE SAO PAULO;4;HISTORIA;HISTÓRIA;MESTRADO;DESATIVADO;SAO PAULO`);
check("only this year's open master's are taken from Brazil", br.items.length === 1 && br.items[0].record.fieldSlug === "computer-science", JSON.stringify(br.stats));
const brSlugs = new Set((await q(`select slug from fields`)).map((r: any) => r.slug));
check("every Brazilian field exists", AREAS.every(a => brSlugs.has(a[1])), JSON.stringify(AREAS.map(a => a[1]).filter(v => !brSlugs.has(v))));

const ltRows = `prg_pavad_lt,prg_pavad_en,stud_pakopa_en,prg_isreg_data,prg_reg_inst_lt,prg_reg_inst_en,prg_reg_inst_tipas,stud_sritis_en,prg_apimtis_kred
Informatika,Informatics,Second cycle studies,,Vilniaus universitetas,Vilnius University,Universitetas,Information and Communication Technologies (ICT‘s),120.0
Sena,Old,Second cycle studies,2020-01-01,Vilniaus universitetas,Vilnius University,Universitetas,Law,90.0
Kinas,Film Art,First cycle studies,,Akademija,Academy,Universitetas,Arts,240.0`;
const lt = mapLithuania(ltRows);
check("only open Lithuanian master's are taken", lt.items.length === 1, JSON.stringify(lt.stats));
check("they use the English name and length", lt.items[0].record.title === "Master's in Informatics" && lt.items[0].record.program.durationMonths === 24 && lt.items[0].record.university.name === "Vilnius University", JSON.stringify(lt.items[0].record));
const ltSlugs = new Set((await q(`select slug from fields`)).map((r: any) => r.slug));
check("every Lithuanian field exists", Object.values(GROUPS).every(v => ltSlugs.has(v)), JSON.stringify(Object.values(GROUPS).filter(v => !ltSlugs.has(v))));

console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
