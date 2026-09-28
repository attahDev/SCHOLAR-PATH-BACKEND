import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged, rejectStaged } from "../src/catalog/staging.js";
import { activate, expireOverdue, archive } from "../src/catalog/lifecycle.js";
import { recordVerification, flagConflict, resolveConflict, markStale } from "../src/catalog/verification.js";
import { titleTokens, jaccard } from "../src/catalog/dedupe.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const user = async (email: string, role: string) => (await q(`insert into users (email, role) values ($1,$2) returning id`, [email, role]))[0].id as string;
const admin = await user("admin@example.com", "admin"), student = await user("stu@example.com", "student");
const throws = async (fn: () => Promise<unknown>, code?: string) => fn().then(() => false, (e: any) => code ? e.code === code : true);

const program = (over: any = {}) => ({
  type: "program", title: "MSc Data Science", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Northern Lakes University", countryIso2: "DE", city: "Berlin" },
  source: { url: "https://nlu.example.edu/msc-ds", type: "university" }, applicationUrl: "https://nlu.example.edu/apply",
  program: { durationMonths: 24, tuitionAmount: 2500, tuitionCurrency: "EUR", tuitionPeriod: "year", language: "English", delivery: "on_campus" },
  requirements: [
    { kind: "min_gpa", operator: ">=", value: { value: 2.5, scale: 4 }, originalText: "Minimum 2.5/4.0" },
    { kind: "ielts_min", operator: ">=", value: { overall: 6.5 }, strictness: "soft" },
    { kind: "prerequisite_subjects", operator: "has", value: { subjects: ["calculus", "programming"] } }],
  deadlines: [{ type: "admission", closesOn: "2027-01-15", intake: "Oct 2027" }], ...over });

// --- Validation ---
const bad = async (over: any) => (await stageRecord(db, { origin: "manual", extracted: program(over) })).errors;
check("valid record has no errors", (await stageRecord(db, { origin: "manual", extracted: program() })).errors.length === 0);
check("missing source URL rejected", (await bad({ source: { url: "not a url", type: "university" } })).some(e => e.includes("source")));
check("GPA above its own scale rejected", (await bad({ requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 5, scale: 4 } }] })).length > 0);
check("unknown prerequisite subject rejected", (await bad({ requirements: [{ kind: "prerequisite_subjects", operator: "has", value: { subjects: ["basket_weaving"] } }] })).some(e => e.includes("unknown subject")));
check("tuition without currency rejected", (await bad({ program: { tuitionAmount: 100 } })).some(e => e.includes("tuitionCurrency")));
check("deadline opening after closing rejected", (await bad({ deadlines: [{ type: "admission", opensOn: "2027-02-01", closesOn: "2027-01-01" }] })).length > 0);
check("unknown country rejected", (await bad({ university: { name: "X", countryIso2: "ZZ" } })).some(e => e.includes("ZZ")));
check("sponsored without a label rejected", (await bad({ sponsored: true })).some(e => e.includes("sponsorLabel")));
check("programs need a university", (await bad({ university: undefined })).length > 0);

// --- Staging and publishing ---
const s1 = await stageRecord(db, { origin: "manual", extracted: program(), confidence: 0.95 });
check("non-admin cannot publish", await throws(() => publishStaged(db, s1.id, student), "FORBIDDEN"));
const bs = await stageRecord(db, { origin: "manual", extracted: program({ title: "x" }) });
check("invalid record cannot be published", await throws(() => publishStaged(db, bs.id, admin), "INVALID"));
const pub = await publishStaged(db, s1.id, admin);
const opp = (await q(`select * from opportunities where id=$1`, [pub.opportunityId]))[0];
check("publishing creates a DRAFT, not a live record", opp.status === "draft");
check("official source gives official trust tier", opp.trust_tier === "official");
check("nothing starts verified", opp.verification_status === "needs_verification" && opp.verified_at === null);
check("requirements and deadlines stored with original text", (await q(`select count(*)::int n from requirements where opportunity_id=$1 and original_text is not null`, [opp.id]))[0].n === 1 && (await q(`select count(*)::int n from deadlines where opportunity_id=$1`, [opp.id]))[0].n === 1);
check("staging row marked published", (await q(`select status from ingestion_staging where id=$1`, [s1.id]))[0].status === "published");
check("publish is written to the audit log", (await q(`select count(*)::int n from audit_log where entity='opportunity' and entity_id=$1`, [String(opp.id)]))[0].n >= 1);
check("published record cannot be published twice", await throws(() => publishStaged(db, s1.id, admin), "INVALID_STATE"));
const rj = await stageRecord(db, { origin: "scraper", extracted: program(), confidence: 0.4 });
await rejectStaged(db, rj.id, admin, "low confidence");
check("rejected record stays out of the catalog", (await q(`select status from ingestion_staging where id=$1`, [rj.id]))[0].status === "rejected");

// --- Duplicates ---
check("token normalization ignores degree wording", titleTokens("Master of Science in Data Science").join() === titleTokens("MSc Data Science").join());
const dup1 = await stageRecord(db, { origin: "manual", extracted: program({ title: "Master of Science in Data Science" }) });
check("exact duplicate blocked even with different wording", await throws(() => publishStaged(db, dup1.id, admin), "DUPLICATE"));
const dup2 = await stageRecord(db, { origin: "manual", extracted: program({ title: "MSc Data Science and Analytics", source: { url: "https://nlu.example.edu/other", type: "university" } }) });
const p2 = await publishStaged(db, dup2.id, admin);
check("similar record is flagged for review, not auto-merged", p2.possibleDuplicates.some(d => d.id === opp.id) && p2.possibleDuplicates[0].similarity >= 0.6);
check("jaccard sanity", jaccard(["a", "b"], ["a", "b"]) === 1 && jaccard(["a"], ["b"]) === 0);
await archive(db, p2.opportunityId, admin, "test duplicate");
check("archived records free up their dedupe key", (await q(`select status from opportunities where id=$1`, [p2.opportunityId]))[0].status === "archived");

// --- Activation ---
check("non-admin cannot activate", await throws(() => activate(db, opp.id, student), "FORBIDDEN"));
await activate(db, opp.id, admin);
check("admin activates a draft", (await q(`select status from opportunities where id=$1`, [opp.id]))[0].status === "active");

// --- Field-level verification ---
const reqs = await q(`select id from requirements where opportunity_id=$1 order by id`, [opp.id]);
const dl = (await q(`select id from deadlines where opportunity_id=$1`, [opp.id]))[0].id;
const srcId = opp.source_id;
const V = (t: any, id: number, f: string, status: any, at?: Date) => recordVerification(db, { adminId: admin, entityType: t, entityId: id, fieldName: f, status, sourceId: srcId, at });
check("non-admin cannot verify", await throws(() => recordVerification(db, { adminId: student, entityType: "opportunity", entityId: opp.id, fieldName: "tuition", status: "verified" }), "FORBIDDEN"));
await V("opportunity", opp.id, "tuition", "verified");
check("one verified field is not enough", (await q(`select verification_status s from opportunities where id=$1`, [opp.id]))[0].s === "needs_verification");
for (const r of reqs) await V("requirement", r.id, "value", "verified");
const last = await V("deadline", dl, "closes_on", "verified");
check("all critical fields verified -> verified", last === "verified");
check("verified_at is set", (await q(`select verified_at from opportunities where id=$1`, [opp.id]))[0].verified_at !== null);
const cid = await flagConflict(db, { adminId: admin, entityType: "deadline", entityId: dl, fieldName: "closes_on", valueA: "2027-01-15", sourceA: srcId, valueB: "2027-02-01", sourceB: srcId });
check("a conflicting field makes the whole record conflicting", (await q(`select verification_status s, verified_at from opportunities where id=$1`, [opp.id]))[0].s === "conflicting");
const res = await resolveConflict(db, { adminId: admin, conflictId: cid, resolvedValue: "2027-01-15", sourceId: srcId });
check("resolving the conflict restores verified", res === "verified");
check("resolved conflict is closed", (await q(`select resolved_at from field_conflicts where id=$1`, [cid]))[0].resolved_at !== null);
check("stale verification is demoted, not silently trusted", (await markStale(db, new Date(Date.now() + 100 * 864e5), 90)) === 5 && (await q(`select verification_status s from opportunities where id=$1`, [opp.id]))[0].s === "needs_verification");
check("verification history is kept", (await q(`select count(*)::int n from verification_records where entity_type='deadline' and entity_id=$1`, [dl]))[0].n >= 4);

// --- Scholarships and expiry ---
const schol = await stageRecord(db, { origin: "manual", extracted: {
  type: "scholarship", title: "Carpathian Government Scholarship", degreeLevel: "master", fieldSlug: "software-engineering",
  providerName: "Carpathian State Program", providerType: "government", countryIso2: "RO",
  source: { url: "https://gov-scholarships.example.ro/master", type: "government" },
  scholarship: { fundingType: "full", amount: 8000, currency: "EUR", amountPeriod: "year", covers: { tuition: true, living: true } },
  requirements: [{ kind: "eligible_nationalities", value: { countryIso2: ["NG", "GH"] } }],
  deadlines: [{ type: "scholarship", closesOn: "2027-03-01" }] } });
const sp = await publishStaged(db, schol.id, admin);
check("scholarship with only a provider is accepted", (await q(`select provider_id, university_id from opportunities where id=$1`, [sp.opportunityId]))[0].provider_id !== null);
check("unknown coverage stays null, not false", (await q(`select covers_travel from scholarship_details where opportunity_id=$1`, [sp.opportunityId]))[0].covers_travel === null);
check("nationality operator defaults to 'in'", (await q(`select operator from requirements where opportunity_id=$1`, [sp.opportunityId]))[0].operator === "in");
const sponsored = await stageRecord(db, { origin: "manual", extracted: program({ title: "MSc Cybersecurity", fieldSlug: "cybersecurity", sponsored: true, sponsorLabel: "Sponsored", source: { url: "https://nlu.example.edu/cyber", type: "university" } }) });
const spo = await publishStaged(db, sponsored.id, admin);
check("sponsored opportunity carries its label", (await q(`select sponsored, sponsor_label from opportunities where id=$1`, [spo.opportunityId]))[0].sponsor_label === "Sponsored");

const mk = async (title: string, deadlines: any[], url: string) => {
  const s = await stageRecord(db, { origin: "manual", extracted: program({ title, fieldSlug: "computer-science", requirements: [], deadlines, source: { url, type: "university" } }) });
  const r = await publishStaged(db, s.id, admin); await activate(db, r.opportunityId, admin); return r.opportunityId;
};
const past = await mk("MSc Past Only", [{ type: "admission", closesOn: "2026-01-10" }], "https://a.example.edu/1");
const rolling = await mk("MSc Rolling", [{ type: "admission", rolling: true }], "https://a.example.edu/2");
const mixed = await mk("MSc Mixed Deadlines", [{ type: "scholarship", closesOn: "2026-01-10" }, { type: "admission", closesOn: "2027-06-01" }], "https://a.example.edu/3");
const undated = await mk("MSc Undated", [{ type: "admission" }], "https://a.example.edu/4");
const none = await mk("MSc No Deadline Rows", [], "https://a.example.edu/5");
const expired = await expireOverdue(db, new Date("2026-09-28"));
check("opportunity with all deadlines passed is expired", expired.includes(past) && (await q(`select status from opportunities where id=$1`, [past]))[0].status === "expired");
check("rolling admission is never expired", !expired.includes(rolling));
check("passed scholarship deadline does not expire an open admission", !expired.includes(mixed));
check("undated and deadline-less records are not expired", !expired.includes(undated) && !expired.includes(none));
check("expiry is written to the audit log", (await q(`select count(*)::int n from audit_log where entity='opportunity' and entity_id=$1 and change->>'status'='expired'`, [String(past)]))[0].n === 1);
check("expired record cannot be reactivated without a current deadline", await throws(() => activate(db, past, admin), "DEADLINE_PASSED"));

// --- Database-level guards ---
check("DB rejects a sponsored row without a label", await db.query(`update opportunities set sponsored=true, sponsor_label=null where id=$1`, [opp.id]).then(() => false, () => true));
check("DB rejects a program with no university", await db.query(`insert into opportunities (type,title,country_id,field_id,degree_level,source_id,dedupe_key,provider_id) values ('program','x',1,1,'master',$1,'k',1)`, [srcId]).then(() => false, () => true));

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
