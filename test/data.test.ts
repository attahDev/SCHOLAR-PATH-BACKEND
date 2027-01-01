import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { runRegisters } from "../src/sources/registers/run.js";
import { autoPublishAll, systemId } from "../src/sources/auto.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { listOpps } from "../src/catalog/review.js";
import { dataOverview, listSchools, schoolBrief, listingBrief, HAS, GAP_KEYS } from "../src/admin/data.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

// Data: two register imports, plus one listing typed in by hand with every detail filled in
const H = "CRICOS Provider Code,Institution Name,CRICOS Course Code,Course Name,Course Level,Foundation Studies,Field of Education 1 Narrow Field,Duration (Weeks),Tuition Fee,Expired";
const csv = [H,
  "00026A,University of Sydney,000001A,Master of Information Technology,Masters Degree (Coursework),No,0201 Computer Science,104,\"$88,000.00\",No",
  "00026A,University of Sydney,000002B,Bachelor of Nursing,Bachelor Degree,No,0603 Nursing,156,$0.00,No"].join("\n");
const school = { id: 100, school: { name: "Alpha State University", city: "Austin", school_url: "alpha.edu", ownership: 1 }, latest: { cost: { tuition: { out_of_state: 31000 } }, programs: { cip_4_digit: [{ code: "1101", title: "Computer Science", credential: { level: 5 } }] } } };
process.env.COLLEGE_SCORECARD_API_KEY = "k";
await runRegisters(db, { fetchHtml: async () => { throw new Error("off"); }, fetchForm: async () => { throw new Error("off"); }, fetchText: async () => csv, fetchPage: async (_k, p) => ({ results: p === 0 ? [school] : [], total: 1 }), sleep: async () => {} });
await autoPublishAll(db, 60000);
const sys = await systemId(db);
const manual = { type: "program", title: "MSc Data Science", degreeLevel: "master", fieldSlug: "data-science", countryIso2: "DE",
  university: { name: "TU Munich", countryIso2: "DE", city: "Munich", website: "https://www.tum.de" }, source: { url: "https://www.tum.de/msc-ds", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 1500, tuitionCurrency: "EUR", tuitionPeriod: "year", language: "English", delivery: "on_campus", outline: "Statistics, machine learning, a thesis." },
  requirements: [{ kind: "ielts_min", strictness: "hard", value: { overall: 6.5 } }, { kind: "min_gpa", strictness: "hard", operator: ">=", value: { value: 3, scale: 4 } }],
  deadlines: [{ type: "admission", closesOn: "2099-06-01", intake: "Winter 2099" }] };
const st = await stageRecord(db, { origin: "manual", extracted: manual, confidence: 1 });
const pub = await publishStaged(db, st.id, sys); await activate(db, pub.opportunityId, sys);
const adm = sys;

// Overview
const ov = await dataOverview(db, adm);
check("the overview counts every live listing", ov.total.n === 4, JSON.stringify(ov.total));
const src = Object.fromEntries(ov.bySource.map((s: any) => [s.key, s]));
check("it splits them by where they came from", src.cricos.n === 2 && src.scorecard.n === 1 && src.manual.n === 1, JSON.stringify(ov.bySource.map((s: any) => [s.key, s.n])));
check("an imported programme has no requirements, a typed one does", src.cricos.requirements === 0 && src.manual.requirements === 1);
check("coverage is counted per detail", src.cricos.duration === 2 && src.cricos.tuition === 1 && src.manual.language === 1 && src.manual.outline === 1 && src.manual.deadline === 1, JSON.stringify(src.cricos));
check("coverage is also split by country", ov.byCountry.find((c: any) => c.key === "AU")?.n === 2 && ov.byCountry.find((c: any) => c.key === "DE")?.requirements === 1);
check("the overview counts schools and what we know about them", ov.schools.n >= 3 && ov.schools.with_live === 3 && ov.schools.website >= 2, JSON.stringify(ov.schools));
check("every gap has a plain-language label", GAP_KEYS.every(k => ov.gapLabels[k]));

// Listings: filters by source and by what is missing
const l0 = await listOpps(db, adm, "active", undefined, { gap: "requirements" });
check("filtering by a missing detail finds only listings without it", l0.total === 3 && !l0.opportunities.some((o: any) => o.title === "MSc Data Science"), JSON.stringify(l0.total));
check("filtering by source works", (await listOpps(db, adm, "active", undefined, { source: "scorecard" })).total === 1 && (await listOpps(db, adm, "active", undefined, { source: "manual" })).total === 1);
check("filters combine", (await listOpps(db, adm, "active", undefined, { source: "cricos", gap: "tuition" })).total === 1);
check("an unknown gap name is ignored, not run as SQL", (await listOpps(db, adm, "active", undefined, { gap: "1=1; drop table opportunities" })).total === 4);
const row = (await listOpps(db, adm, "active", undefined, { source: "cricos", gap: "tuition" })).opportunities[0];
check("each row carries its tags and gaps", row.title === "Bachelor of Nursing" && row.gaps.includes("No requirements" === "" ? "" : "requirements") && row.tags.some((t: any) => t.kind === "gap" && t.label === "No requirements") && row.tags.some((t: any) => t.kind === "source" && /CRICOS/.test(t.label)) && row.tags.some((t: any) => t.kind === "level" && t.label === "Bachelor's"), JSON.stringify(row.tags));
check("a complete listing has no gaps but verification", (await listOpps(db, adm, "active", undefined, { source: "manual" })).opportunities[0].gaps.join() === "verified");

// Schools
const sc = await listSchools(db, adm, { country: "AU" });
check("schools list with their live programmes", sc.total >= 1 && sc.schools.find((s: any) => s.name === "University of Sydney")?.live === 2, JSON.stringify(sc.schools.map((s: any) => [s.name, s.live])));
check("schools show how many have requirements and deadlines", (await listSchools(db, adm, { q: "Munich" })).schools[0].with_requirements === 1 && (await listSchools(db, adm, { q: "Munich" })).schools[0].with_deadline === 1);
check("schools with no programmes can be found", (await listSchools(db, adm, { programmes: "none" })).schools.every((s: any) => s.live === 0) && (await listSchools(db, adm, { programmes: "with" })).total === 3);
const sid = (await q(`select id from universities where name = 'TU Munich'`))[0].id;
const brief = await schoolBrief(db, adm, sid);
check("a school brief lists its programmes with tags", brief.programmes.length === 1 && brief.programmes[0].tags.some((t: any) => t.kind === "level") && brief.live === 1);
check("it lists the school facts we are missing", brief.missingFacts.includes("Admissions page") && !brief.missingFacts.includes("Website") && brief.missingFacts.includes("Logo"), JSON.stringify(brief.missingFacts));
await q(`insert into watch_pages (url, kind, school, country_iso2) values ('https://www.tum.de/masters', 'index', 'TU Munich', 'DE')`);
check("it lists the pages the crawler watches for that school", (await schoolBrief(db, adm, sid)).pages.length === 1);
let nf = ""; try { await schoolBrief(db, adm, 999999); } catch (e: any) { nf = e.code; }
check("an unknown school is not found", nf === "NOT_FOUND");

// Listing brief
const oid = pub.opportunityId;
const lb = await listingBrief(db, adm, oid);
check("a listing brief holds every detail", lb.listing.title === "MSc Data Science" && lb.program.language_of_instruction === "English" && lb.program.outline.startsWith("Statistics") && lb.requirements.length === 2 && lb.deadlines[0].intake === "Winter 2099");
check("it says where the listing came from", lb.sourceLabel === "Added by hand" && lb.provenance.length === 1 && lb.provenance[0].origin === "manual" && lb.source?.url === "https://www.tum.de/msc-ds", JSON.stringify([lb.sourceLabel, lb.provenance.length]));
const aid = (await q(`select o.id from opportunities o where o.title = 'Master of Information Technology'`))[0].id;
const ab = await listingBrief(db, adm, aid);
check("an imported listing shows its register and its flagged fields", /CRICOS/.test(ab.sourceLabel) && ab.provenance[0].external_ref === "cricos:000001A" && ab.provenance[0].uncertain.includes("no_deadline") && ab.verification.some((v: any) => v.field_name === "deadline"), JSON.stringify(ab.provenance[0]));
check("its gaps are listed", ab.gaps.includes("requirements") && ab.gaps.includes("deadline") && !ab.gaps.includes("duration"));
check("nothing in the brief is a has_ helper column", !Object.keys(ab.listing).some(k => k.startsWith("has_")));
check("every gap expression is valid SQL", (await Promise.all(GAP_KEYS.map(async k => { try { await q(`select count(*) from opportunities o join countries c on c.id=o.country_id left join universities u on u.id=o.university_id left join program_details pd on pd.opportunity_id=o.id left join scholarship_details sd on sd.opportunity_id=o.id where ${HAS[k]}`); return true; } catch { return false; } }))).every(Boolean));

console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
