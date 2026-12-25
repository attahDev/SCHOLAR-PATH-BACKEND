import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { setPersonal } from "../src/profile/onboarding.js";
import { addEducation } from "../src/profile/education.js";
import { setFieldPreferences, setLocationPreferences } from "../src/profile/preferences.js";
import { claim, enqueue } from "../src/jobs.js";
import { supply } from "../src/sources/supply.js";
import { stageBatch } from "../src/sources/registers/run.js";
import { autoPublish } from "../src/sources/auto.js";
import { queueDue, outbound } from "../src/sources/watch.js";
import { mapDuo, mapMur, mapPolon, mapMonMaster, mapUk, CAH, SECTORS } from "../src/sources/registers/eu.js";
import { register } from "../src/auth/service.js";
import { dashboardFor, catchUp } from "../src/decision/engine.js";
import { processOne } from "../src/runner.js";
import { loadOpportunityBundle } from "../src/decision/opportunityBundle.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const drain = async () => { while (await processOne(db, "decision")); while (await processOne(db, "notify")); };

const admin = (await q(`insert into users (email, role) values ('admin@example.com','admin') returning id`))[0].id as string;
const { userId } = await register(db, "stu@example.com", "correct-horse-1");
await setPersonal(db, userId, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
await addEducation(db, userId, { institutionName: "Unilag", degreeLevel: "bachelor", fieldSlug: "computer-science", status: "completed" } as any);
await drain();
check("no matches before anything is live", (await dashboardFor(db, userId)).length === 0);

const staged = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Late Arrival", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Late University", countryIso2: "DE" }, source: { url: "https://late.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, staged.id, admin);
await activate(db, pub.opportunityId, admin);
await drain();
check("a new listing reaches an existing student", (await dashboardFor(db, userId)).length === 1);

await db.query(`delete from decision_results`);
check("catch up finds listings with no decision", await catchUp(db) === 1);
await catchUp(db);
check("catch up does not queue twice", (await q(`select 1 from jobs where type='recompute_user' and status='queued'`)).length === 1);
await drain();
check("catch up fills the gap", (await dashboardFor(db, userId)).length === 1);
check("nothing left to catch up", await catchUp(db) === 0);

await setPersonal(db, admin, { fullName: "Boss" });
await setFieldPreferences(db, admin, ["data-science"], "primary");
await drain();
await db.query(`delete from jobs`);
const two = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "Master of Total Fees", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Late University", countryIso2: "DE" }, source: { url: "https://late.example.edu/total", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 33036, tuitionCurrency: "AUD", tuitionPeriod: "total" },
  requirements: [], deadlines: [] } });
const next = await publishStaged(db, two.id, admin);
await activate(db, next.opportunityId, admin);
await drain();
check("a new listing reaches an admin with a profile", (await dashboardFor(db, admin)).some((r: any) => r.opportunity_id === next.opportunityId));
const law = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "LLM Elsewhere", degreeLevel: "master", fieldSlug: "international-law",
  university: { name: "Late University", countryIso2: "DE" }, source: { url: "https://late.example.edu/llm", type: "university" },
  program: { durationMonths: 12, tuitionAmount: 1000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [], deadlines: [] } });
const other = await publishStaged(db, law.id, admin);
await activate(db, other.opportunityId, admin);
await drain();
const unrelated = async () => (await dashboardFor(db, userId)).some((r: any) => r.opportunity_id === other.opportunityId);
check("an unrelated field never shows", !(await unrelated()));
await db.query(`delete from decision_results where user_id=$1`, [userId]);
await catchUp(db);
await drain();
check("a full recompute keeps it out", !(await unrelated()) && (await dashboardFor(db, userId)).length > 0);
check("catch up settles", await catchUp(db) === 0);
const add = async (title: string, fieldSlug: string, countryIso2: string) => {
  const s = await stageRecord(db, { origin: "manual", extracted: {
    type: "program", title, degreeLevel: "master", fieldSlug,
    university: { name: `${title} University`, countryIso2 }, source: { url: `https://late.example.edu/${fieldSlug}`, type: "university" },
    program: { durationMonths: 12, tuitionAmount: 1000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
    requirements: [], deadlines: [] } });
  const p = await publishStaged(db, s.id, admin);
  await activate(db, p.opportunityId, admin);
  return p.opportunityId;
};
await setLocationPreferences(db, userId, ["DE"], "preferred");
const family = [await add("MSc Robots", "robotics", "NL"), await add("MSc Games", "game-development", "SE")];
const accounts = await add("MSc Accounts", "accounting", "DE");
await drain();
const seen = (await dashboardFor(db, userId)).map((r: any) => r.opportunity_id);
check("the whole discipline shows, any country", family.every(id => seen.includes(id)));
check("accounting stays out of computing", !seen.includes(accounts));
check("preferred countries come first", !family.includes(seen[0]));
check("catch up still settles", await catchUp(db) === 0);
const staged2 = await stageBatch(db, [{ ref: "cricos:test:1", uncertain: [], record: { type: "program", title: "Master of Waiting", degreeLevel: "master", fieldSlug: "data-science", countryIso2: "AU",
  university: { name: "Waiting University", countryIso2: "AU" }, source: { url: "https://waiting.example.edu/msc", type: "government" }, program: {}, requirements: [], deadlines: [] } } as any]);
const au = (await supply(db, admin)).rows.find((r: any) => r.source === "cricos" && r.iso === "AU");
check("supply shows what is waiting", staged2 === 1 && au?.waiting === 1 && au.live === 0, JSON.stringify(au));
await autoPublish(db);
const after = (await supply(db, admin)).rows.find((r: any) => r.source === "cricos" && r.iso === "AU");
check("supply moves it to live", after?.live === 1 && after.waiting === 0, JSON.stringify(after));
await drain();
await db.query(`delete from jobs`);
const page = async (url: string, kind: string) => (await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ($1,$2,'S','DE','university') returning id`, [url, kind]))[0].id;
await enqueue(db, "ingest", "check_page", { pageId: await page("https://s.example.edu/", "index") });
const course = await page("https://s.example.edu/msc", "programme");
await enqueue(db, "ingest", "check_page", { pageId: course });
check("course pages are read before site pages", (await claim(db, "ingest"))?.payload.pageId === course);
const bundle = await loadOpportunityBundle(db, next.opportunityId);
check("a total AUD fee becomes a yearly EUR fee", bundle.tuitionEur === 10000, String(bundle.tuitionEur));

await db.query(`delete from jobs`);
await db.query(`update watch_pages set status = 'paused'`);
await page("https://us.example.edu/msc", "programme");
await db.query(`update watch_pages set country_iso2 = 'US' where url = 'https://us.example.edu/msc'`);
const ke = await page("https://ke.example.edu/msc", "programme");
await db.query(`update watch_pages set country_iso2 = 'KE' where id = $1`, [ke]);
await queueDue(db, new Date(), 1, "read");
check("other countries are crawled before the US", (await claim(db, "ingest"))?.payload.pageId === ke);
await stageBatch(db, Array.from({ length: 60 }, (_, i) => ({ ref: `cricos:cap:${i}`, uncertain: [], record: { type: "program", title: `Master of Cap ${i}`, degreeLevel: "master", fieldSlug: "data-science", countryIso2: "AU",
  university: { name: "Cap University", countryIso2: "AU" }, source: { url: `https://cap.example.edu/${i}`, type: "government" }, program: {}, requirements: [], deadlines: [] } })) as any);
await autoPublish(db);
await autoPublish(db);
const today = Number((await q(`select count(*)::int n from ingestion_staging where origin = 'import' and status = 'published'`))[0].n);
check("register publishing is capped per day", today === 50, String(today));
await db.query(`delete from jobs`);
await db.query(`update watch_pages set status = 'paused' where url not like 'https://www.qualifax.ie/%'`);
await db.query(`update watch_pages set status = 'active' where url like 'https://www.qualifax.ie/%'`);
await db.query(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://early.example.edu/', 'index', 'Early', 'DE', 'university')`);
await queueDue(db, new Date(), 20, "discover");
const portal = Number((await q(`select count(*)::int n from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int where w.url like 'https://www.qualifax.ie/%'`))[0].n);
check("the Irish course list is crawled early", portal === 20, String(portal));
const list = "https://studyinestonia.ee/study/programmes/masters-programmes";
check("course links to universities are followed", ["http://www.ut.ee/compsci", "https://taltech.ee/en/masters-programmes/law", "https://www.vives.be/en/applied/manned-aviation"].every(u => outbound(u, list)));
check("other links on a list are ignored", !["https://studyinestonia.ee/living", "https://estonia.dreamapply.com/courses/course/1", "https://www.facebook.com/studyinestonia", "http://ut.ee/ask", "https://harno.ee/en", "mailto:study@taltech.ee"].some(u => outbound(u, list)));
await db.query(`delete from jobs`);
await db.query(`update watch_pages set status = 'paused'`);
for (const [url, iso] of [["https://first.example.ke/msc", "KE"], ["https://first.example.pl/msc", "PL"]]) await db.query(`update watch_pages set country_iso2 = $2, status = 'active' where id = $1`, [await page(url, "programme"), iso]);
await queueDue(db, new Date(), 1, "read");
check("Europe is crawled first", (await q(`select w.country_iso2 iso from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int`))[0].iso === "PL");
await db.query(`delete from jobs`);
await db.query(`update watch_pages set status = 'paused'`);
for (const [url, iso] of [["https://want.example.pl/law", "PL"], ["https://want.example.de/law", "DE"], ["https://want.example.de/computer-science", "DE"]]) await db.query(`update watch_pages set country_iso2 = $2, status = 'active' where id = $1`, [await page(url, "programme"), iso]);
const next1 = async () => { await queueDue(db, new Date(), 1, "read"); return (await q(`select w.url from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int order by j.id desc limit 1`))[0].url; };
check("a student's country and field are read first", await next1() === "https://want.example.de/computer-science");
check("then the rest of the student's country", await next1() === "https://want.example.de/law");
await db.query(`delete from jobs`);
const duo = mapDuo('INSTELLINGSCODE,INSTELLINGSNAAM,ERKENDEOPLEIDINGSCODE,INSTROOM_EINDDATUM,OPLEIDINGSEENHEID_NAAM,OPLEIDINGSEENHEID_INTERNATIONALE_NAAM,NIVEAU,STUDIELAST,ISCED\n21PB,Universiteit X,0100,,Informatica,Computer Science,WO-MA,120,\n21PB,Universiteit X,0101,01-01-2020,Oud,Old,WO-MA,60,\n').items;
check("Dutch courses are read", duo.length === 1 && duo[0].record.title === "Master's in Computer Science" && duo[0].record.fieldSlug === "computer-science" && duo[0].record.program.durationMonths === 24, JSON.stringify(duo));
const mur = mapMur('AnnoA;AteneoCOD;AteneoNOME;ClasseNUMERO;ClasseNOME;CorsoNOME;SedeC;SedeP;CorsoLingua\n2022/2023;1;Uni Y;L-31;Scienze informatiche;Informatica;a;b;ITA\n2023/2024;1;Uni Y;LM-18;Informatica;INFORMATICA;a;b;ITA\n').items;
check("Italian courses are read for the latest year", mur.length === 1 && mur[0].record.degreeLevel === "master" && mur[0].record.title === "Master's in Informatica", JSON.stringify(mur));
const pl = mapPolon([{ courseUuid: "a1", courseName: "Informatyka", leadingInstitutionName: "Uniwersytet Z", currentStatusCode: "3", liquidationDate: null, levelName: "drugiego stopnia", iscedCode: "0613", courseInstances: [{ numberOfSemesters: "4" }] }]).items;
check("Polish courses are read", pl.length === 1 && pl[0].record.fieldSlug === "software-engineering" && pl[0].record.program.durationMonths === 24, JSON.stringify(pl));
await db.query(`update ingestion_staging set status = 'rejected' where status = 'pending'`);
await stageBatch(db, [...duo, ...mur, ...pl]);
const eu = await autoPublish(db);
check("European register courses publish even when the US and Australia cap is used up", eu.published === 3, JSON.stringify(eu));
const fr = mapMonMaster('session;eta_uai;eta_nom;inm;mention;inmp;parcours;secteur_disci\n2025;A;Univ Lyon;1;DROIT;;;36\n2026;A;Univ Lyon;2;INFORMATIQUE;2-01;"Réseaux; sécurité";14\n2026;A;Univ Lyon;3;CYBERSECURITE;;;14\n').items;
check("French masters are read for the latest year", fr.length === 2 && fr[0].record.title === "Master's in Informatique: Réseaux; sécurité" && fr[0].record.fieldSlug === "computer-science" && fr[1].record.fieldSlug === "cybersecurity", JSON.stringify(fr));
const slugs = new Set((await q(`select slug from fields`)).map((r: any) => r.slug));
check("French field codes all exist", Object.values(SECTORS).every(v => slugs.has(v)), Object.values(SECTORS).filter(v => !slugs.has(v)).join(","));
const uk = mapUk(gunzipSync(readFileSync("data/uk.csv.gz")).toString("utf8"));
check("the packed UK file is read", uk.items.length > 25000, JSON.stringify(uk.stats));
check("UK subject codes all exist", Object.values(CAH).every(v => slugs.has(v)), Object.values(CAH).filter(v => !slugs.has(v)).join(","));
await db.query(`update ingestion_staging set status = 'rejected' where status = 'pending'`);
await stageBatch(db, uk.items.filter((_, i) => i % 1000 === 0));
const gb = await autoPublish(db);
check("UK courses publish", gb.published >= 20, JSON.stringify(gb));
console.log(`${total - failures}/${total} passed`);
if (failures) process.exit(1);
