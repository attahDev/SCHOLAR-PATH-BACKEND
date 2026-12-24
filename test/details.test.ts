import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { setFieldPreferences } from "../src/profile/preferences.js";
import { register, login } from "../src/auth/service.js";
import { setPersonal } from "../src/profile/onboarding.js";
import { recomputeUser } from "../src/decision/engine.js";
import { pageLogo } from "../src/sources/fetch.js";
import { addPages, checkPage } from "../src/sources/watch.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const admin = (await q(`insert into users (email, role) values ('a@example.com','admin') returning id`))[0].id as string;

const B = "https://www.example.edu/masters/ds";
check("logo from structured data wins", pageLogo(`<script type="application/ld+json">{"@type":"CollegeOrUniversity","logo":"/img/crest.png"}</script><img class="site-logo" src="/other.png">`, B) === "https://www.example.edu/img/crest.png");
check("logo from an image marked logo", pageLogo(`<header><img class="navbar-logo" src="/assets/logo.svg" alt="Example University"></header>`, B) === "https://www.example.edu/assets/logo.svg");
check("partner and accreditation logos are skipped", pageLogo(`<img class="partner-logo" src="/p.png"><img alt="accredited logo" src="/a.png">`, B) === null);
check("logo falls back to the touch icon", pageLogo(`<link rel="apple-touch-icon" href="/touch.png"><link rel="icon" href="/favicon.ico">`, B) === "https://www.example.edu/touch.png");
check("an old .ico favicon alone is not used", pageLogo(`<link rel="icon" href="/favicon.ico">`, B) === null);
check("inline data images are ignored", pageLogo(`<img class="logo" src="data:image/png;base64,AAAA">`, B) === null);
check("a page with no logo gives none", pageLogo(`<h1>Hello</h1>`, B) === null);

const base = (over: any = {}) => ({ type: "program", title: "MSc Details", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Details University", countryIso2: "DE", city: "Berlin", website: "https://www.details.edu", logoUrl: "https://www.details.edu/logo.svg" },
  source: { url: "https://www.details.edu/msc", type: "university" }, description: "A two year programme on data.",
  program: { durationMonths: 24, ects: 120, tuitionAmount: 3000, tuitionCurrency: "EUR", tuitionPeriod: "year", applicationFee: 75, applicationFeeCurrency: "EUR", language: "English", delivery: "on_campus", studyMode: "full_time", outline: "Machine learning, statistics, databases" },
  requirements: [{ kind: "ielts_min", value: { overall: 6.5 }, originalText: "IELTS 6.5" }, { kind: "min_gpa", value: { value: 2.8, scale: 4 } }],
  deadlines: [{ type: "admission", closesOn: "2027-06-01", intake: "Winter 2027" }], ...over });

const bads = [{ program: { ...base().program, delivery: "teleport" } }, { program: { ...base().program, studyMode: "sometimes" } },
  { program: { ...base().program, ects: -3 } }, { program: { ...base().program, applicationFeeCurrency: undefined } },
  { university: { ...base().university, logoUrl: "javascript:alert(1)" } }, { university: { ...base().university, website: "not a url" } }];
let caught = 0;
for (const b of bads) if ((await stageRecord(db, { origin: "manual", extracted: base(b) })).errors.length) caught++;
check("bad delivery, mode, credits, fee and links are caught", caught === bads.length, String(caught));

const st = await stageRecord(db, { origin: "manual", extracted: base() });
check("a full record validates", st.errors.length === 0, JSON.stringify(st.errors));
const pub = await publishStaged(db, st.id, admin);
await activate(db, pub.opportunityId, admin);
const uni = (await q(`select * from universities where name = 'Details University'`))[0];
check("the university keeps its logo, site and city", uni.logo_url === "https://www.details.edu/logo.svg" && uni.website === "https://www.details.edu" && uni.city === "Berlin");
const pd = (await q(`select * from program_details where opportunity_id = $1`, [pub.opportunityId]))[0];
check("the extra programme facts are stored", pd.ects === 120 && Number(pd.application_fee) === 75 && pd.application_fee_currency === "EUR" && pd.delivery === "on_campus" && pd.outline.startsWith("Machine"));

const second = await stageRecord(db, { origin: "manual", extracted: base({ title: "MSc Second", source: { url: "https://www.details.edu/msc2", type: "university" }, university: { ...base().university, logoUrl: "https://www.details.edu/other.png", city: null } }) });
await publishStaged(db, second.id, admin);
const uni2 = (await q(`select logo_url, city from universities where name = 'Details University'`))[0];
check("a later programme does not replace the logo or city", uni2.logo_url === "https://www.details.edu/logo.svg" && uni2.city === "Berlin");

const { userId: stu } = await register(db, "stu@example.com", "correct-horse-1");
const sess = await login(db, "stu@example.com", "correct-horse-1");
await setPersonal(db, stu, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
await setFieldPreferences(db, stu, ["computer-science"], "primary");
await recomputeUser(db, stu);
const server = createApiServer(db);
await new Promise<void>(r => server.listen(0, r));
const port = (server.address() as any).port;
const api = async (path: string) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { headers: { authorization: `Bearer ${sess.token}` } }); return { status: r.status, body: await r.json().catch(() => null) }; };

const d = await api(`/opportunities/${pub.opportunityId}`);
check("detail carries the university", d.body.university?.name === "Details University" && d.body.university.logo_url?.endsWith("logo.svg") && d.body.university.country === "Germany" && d.body.university.city === "Berlin", JSON.stringify(d.body.university));
check("detail carries the programme facts", d.body.program?.tuition_amount === 3000 && d.body.program.duration_months === 24 && d.body.program.ects === 120 && d.body.program.delivery === "on_campus" && d.body.program.language_of_instruction === "English");
check("detail lists every requirement as published", d.body.requirements.length === 2 && d.body.requirements[0].kind === "ielts_min" && d.body.requirements[0].original_text === "IELTS 6.5" && d.body.requirements[0].verified === false);
check("detail keeps the description and deadlines", d.body.opportunity.description.startsWith("A two year") && d.body.deadlines[0].intake === "Winter 2027");
check("nothing is flagged to be confirmed by default", d.body.unconfirmed.tuition === false && d.body.unconfirmed.deadline === false);
await q(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ('opportunity', $1, 'tuition', 'needs_verification', 'Not found on the source page. To be confirmed.')`, [pub.opportunityId]);
await q(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ('deadline', $1, 'closes_on', 'needs_verification', 'Not found on the source page. To be confirmed.')`, [d.body.deadlines[0].id]);
const flagged = await api(`/opportunities/${pub.opportunityId}`);
check("flagged fields are reported to students", flagged.body.unconfirmed.tuition === true && flagged.body.unconfirmed.deadline === true && flagged.body.unconfirmed.funding === false, JSON.stringify(flagged.body.unconfirmed));
await q(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ('opportunity', $1, 'tuition', 'verified', 'checked')`, [pub.opportunityId]);
check("a field an admin verifies is no longer flagged", (await api(`/opportunities/${pub.opportunityId}`)).body.unconfirmed.tuition === false);
check("a scholarship has no programme block", (await (async () => {
  const s = await stageRecord(db, { origin: "manual", extracted: { type: "scholarship", title: "Details Grant", degreeLevel: "master", fieldSlug: "computer-science", providerName: "Details Foundation", countryIso2: "DE",
    source: { url: "https://www.details.edu/grant", type: "scholarship_org" }, scholarship: { fundingType: "full", amount: 900, currency: "EUR", amountPeriod: "month" }, requirements: [], deadlines: [] } });
  const p = await publishStaged(db, s.id, admin); await activate(db, p.opportunityId, admin);
  const r = await api(`/opportunities/${p.opportunityId}`);
  return r.body.program === null && r.body.scholarship?.amount === 900 && r.body.provider?.name === "Details Foundation" && r.body.university === null;
})()));

const s = await api(`/opportunities?q=MSc%20Details`);
const row = s.body.results[0];
check("search cards carry school, city, logo and fee", row.university === "Details University" && row.city === "Berlin" && row.logo_url.endsWith("logo.svg") && row.tuition_amount === 3000 && row.tuition_currency === "EUR" && row.duration_months === 24, JSON.stringify(row));
const dash = await api(`/dashboard`);
check("dashboard cards carry the same", dash.body.results.length > 0 && dash.body.results.every((r: any) => "university" in r && "logo_url" in r && "tuition_amount" in r && "country" in r), JSON.stringify(dash.body.results[0]));

const html = `<html><head><title>x</title></head><body><header><img class="logo" src="/brand/crest.svg" alt="Page University"></header><h1>MSc Page Data</h1><p>Tuition 4,200 EUR per year. 24 months. Apply by 1 June 2027. IELTS 6.5.</p><p>${"The programme covers statistics, data engineering and a master thesis with an industry partner. ".repeat(5)}</p></body></html>`;
const reply = JSON.stringify({ relevant: true, confidence: 0.9, record: { type: "program", title: "MSc Page Data", degreeLevel: "master", fieldSlug: "data-science", description: "x y z",
  university: { name: "ignored", countryIso2: "NL", website: "https://www.page.edu", admissionsUrl: "page.edu/apply" }, program: { durationMonths: 24, tuitionAmount: 4200, tuitionCurrency: "EUR", tuitionPeriod: "year", delivery: "on_campus", ects: 120 },
  requirements: [{ kind: "ielts_min", value: { overall: 6.5 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pid = (await addPages(db, admin, [{ url: "https://www.page.edu/msc", school: "Page University", countryIso2: "NL" }]))[0].id!;
await checkPage(db, pid, { llm: { async gen() { return reply; } }, get: async (url: string) => ({ url, type: "text/html", body: html }), now: new Date("2026-12-18T00:00:00Z") });
const ex = (await q(`select extracted, validation_errors from ingestion_staging where source_url = 'https://www.page.edu/msc'`))[0];
check("the reader attaches the logo it found on the page", ex.extracted.university.logoUrl === "https://www.page.edu/brand/crest.svg", JSON.stringify(ex.extracted.university));
check("the reader keeps the school's site and drops a link without a scheme", ex.extracted.university.website === "https://www.page.edu" && ex.extracted.university.admissionsUrl === undefined);
check("the reader's record is valid with the new fields", ex.validation_errors.length === 0, JSON.stringify(ex.validation_errors));

server.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
