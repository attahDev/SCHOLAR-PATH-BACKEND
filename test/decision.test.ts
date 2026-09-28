import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { recordVerification } from "../src/catalog/verification.js";
import { setPersonal, setStatus } from "../src/profile/onboarding.js";
import { addEducation } from "../src/profile/education.js";
import { recordGpa } from "../src/profile/gpa.js";
import { addLanguageTest, setEnglishMedium } from "../src/profile/language.js";
import { saveCourses } from "../src/profile/gpa.js";
import { setPreferences, setFieldPreferences, setLocationPreferences } from "../src/profile/preferences.js";
import { computeDecision, saveDecision, recomputeUser, dashboardFor } from "../src/decision/engine.js";
import { findPathways } from "../src/decision/pathways.js";
import { claim } from "../src/jobs.js";

let failures = 0, total = 0, n = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const user = async (email: string, role = "student") => (await q(`insert into users (email, role) values ($1,$2) returning id`, [email, role]))[0].id as string;

const admin = await user("admin@example.com", "admin");
const stu = await user("stu@example.com");
await setPersonal(db, stu, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
await setStatus(db, stu, "final_year_undergraduate");
const eduId = await addEducation(db, stu, { institutionName: "University of Lagos", institutionCountryIso2: "NG", degreeLevel: "bachelor", fieldSlug: "computer-engineering", status: "enrolled" });
await saveCourses(db, stu, eduId, [
  { name: "Calculus", credits: 3, grade: "A", gradePoint: 5, subjectSlug: "calculus" },
  { name: "Linear Algebra", credits: 3, grade: "B", gradePoint: 4, subjectSlug: "linear_algebra" },
  { name: "Programming", credits: 3, grade: "A", gradePoint: 5, subjectSlug: "programming" },
  { name: "Databases", credits: 3, grade: "B", gradePoint: 4, subjectSlug: "databases" },
]);
// The entered CGPA (3.23/5) is the one that should be current for eligibility checks below,
// so it's recorded last -- saveCourses' calculated GPA is superseded, exactly like a real user
// entering their official CGPA after trying the calculator.
await recordGpa(db, stu, eduId, 3.23, 5, "entered", "second_class_lower");
await setPreferences(db, stu, { targetDegreeLevel: "master", fundingPref: "full_pref", maxAnnualTotalEur: 10000, anywhere: false });
await setFieldPreferences(db, stu, ["artificial-intelligence", "data-science"], "primary");
await setLocationPreferences(db, stu, ["DE", "NL", "SE", "FI", "RO"], "preferred");

// --- Helpers to stage+publish+activate an opportunity in one call ---
async function makeOpportunity(o: {
  title: string; fieldSlug: string; countryIso2?: string; tuition?: number; funding?: "full" | "partial" | "none";
  fundingAmount?: number; minGpa?: { value: number; scale: number }; nationality?: { op: "in" | "not_in"; list: string[] };
  ielts?: number; ieltsSoft?: boolean; prereq?: string[]; deadline?: string;
}) {
  n++;
  const reqs: any[] = [];
  if (o.minGpa) reqs.push({ kind: "min_gpa", operator: ">=", value: o.minGpa });
  if (o.nationality) reqs.push({ kind: "eligible_nationalities", operator: o.nationality.op, value: { countryIso2: o.nationality.list } });
  if (o.ielts) reqs.push({ kind: "ielts_min", operator: ">=", value: { overall: o.ielts }, strictness: o.ieltsSoft ? "soft" : "hard" });
  if (o.prereq) reqs.push({ kind: "prerequisite_subjects", operator: "has", value: { subjects: o.prereq } });
  const isScholarship = o.tuition == null && o.funding !== undefined && !o.countryIso2Only;
  const extracted: any = {
    type: "program", title: o.title, degreeLevel: "master", fieldSlug: o.fieldSlug,
    university: { name: `Test University ${n}`, countryIso2: o.countryIso2 ?? "DE" },
    source: { url: `https://test${n}.example.edu`, type: "university" },
    program: { durationMonths: 24, tuitionAmount: o.tuition ?? 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
    requirements: reqs, deadlines: [{ type: "admission", closesOn: o.deadline ?? "2027-06-01" }],
  };
  const staged = await stageRecord(db, { origin: "manual", extracted });
  const pub = await publishStaged(db, staged.id, admin);
  if (o.funding && o.funding !== "none") {
    await db.query(`insert into scholarship_details (opportunity_id, funding_type, amount, currency, amount_period, covers_tuition, covers_living) values ($1,$2,$3,'EUR','year',true,true)`,
      [pub.opportunityId, o.funding, o.fundingAmount ?? 0]);
  }
  await activate(db, pub.opportunityId, admin);
  return pub.opportunityId;
}
async function verifyAll(oppId: number, status: "verified" | "needs_verification" = "verified") {
  const reqs = (await q(`select id from requirements where opportunity_id=$1`, [oppId])).map((r: any) => r.id);
  const dl = (await q(`select id from deadlines where opportunity_id=$1`, [oppId]))[0]?.id;
  for (const id of reqs) await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: id, fieldName: "value", status });
  if (dl) await recordVerification(db, { adminId: admin, entityType: "deadline", entityId: dl, fieldName: "closes_on", status });
  const sd = (await q(`select 1 from scholarship_details where opportunity_id=$1`, [oppId])).length;
  if (sd) await recordVerification(db, { adminId: admin, entityType: "opportunity", entityId: oppId, fieldName: "funding", status });
}

// F01/F02: GPA met/below, verified
const o1 = await makeOpportunity({ title: "MSc Data Science A", fieldSlug: "data-science", minGpa: { value: 2.0, scale: 4 } });
await verifyAll(o1);
check("F01 GPA met, verified -> Eligible", (await computeDecision(db, stu, o1)).eligibility === "Eligible");
const o2 = await makeOpportunity({ title: "MSc Data Science B", fieldSlug: "data-science", minGpa: { value: 3.5, scale: 4 } });
await verifyAll(o2);
check("F02 GPA below, verified -> Not Eligible", (await computeDecision(db, stu, o2)).eligibility === "Not Eligible");

// F03: unverified unmet -> Unknown (must not reject on unconfirmed data)
const o3 = await makeOpportunity({ title: "MSc Data Science C", fieldSlug: "data-science", minGpa: { value: 3.5, scale: 4 } });
check("F03 GPA below, unverified -> Unknown, not Not Eligible", (await computeDecision(db, stu, o3)).eligibility === "Unknown");

// F04: indicative conversion within margin -> Unknown
const o4 = await makeOpportunity({ title: "MSc Data Science D", fieldSlug: "data-science", minGpa: { value: 6.5, scale: 10 } }); // ratio .65 vs user .646, well within 5%
await verifyAll(o4);
const d4 = await computeDecision(db, stu, o4);
check("F04 within the indicative margin -> Unknown", d4.eligibility === "Unknown", d4.eligibility);

// F05: conflicting field forces Unknown
const o5 = await makeOpportunity({ title: "MSc Data Science E", fieldSlug: "data-science", minGpa: { value: 2.5, scale: 4 } });
const r5 = (await q(`select id from requirements where opportunity_id=$1`, [o5]))[0].id;
await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: r5, fieldName: "value", status: "conflicting" });
check("F05 conflicting requirement -> Unknown", (await computeDecision(db, stu, o5)).eligibility === "Unknown");

// F06/F07: prerequisites
const o6 = await makeOpportunity({ title: "MSc AI Advanced", fieldSlug: "artificial-intelligence", prereq: ["machine_learning"] });
await verifyAll(o6);
check("F06 missing prerequisite, verified -> Not Eligible", (await computeDecision(db, stu, o6)).eligibility === "Not Eligible");
const o7 = await makeOpportunity({ title: "MSc AI Foundations", fieldSlug: "artificial-intelligence", prereq: ["calculus", "programming"] });
await verifyAll(o7);
check("F07 prerequisite covered -> Eligible", (await computeDecision(db, stu, o7)).eligibility === "Eligible");

// F08/F09: nationality
const o8 = await makeOpportunity({ title: "Fortress Scholarship", fieldSlug: "data-science", nationality: { op: "in", list: ["FR", "DE"] } });
await verifyAll(o8);
check("F08 nationality excluded, verified -> Not Eligible", (await computeDecision(db, stu, o8)).eligibility === "Not Eligible");
const o9 = await makeOpportunity({ title: "Open Scholarship", fieldSlug: "data-science", minGpa: { value: 2.0, scale: 4 } });
const r9 = (await q(`select id from requirements where opportunity_id=$1`, [o9]))[0].id;
await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: r9, fieldName: "value", status: "needs_verification" });
check("F09 GPA met but unverified -> Potentially Eligible", (await computeDecision(db, stu, o9)).eligibility === "Potentially Eligible");

// F10: no requirements at all -> Unknown eligibility, but still ranks below Eligible
const o10 = await makeOpportunity({ title: "MSc No Published Requirements", fieldSlug: "data-science" });
check("F10 no requirements published -> Unknown", (await computeDecision(db, stu, o10)).eligibility === "Unknown");

// F11: soft IELTS never blocks eligibility even if failed
const o11 = await makeOpportunity({ title: "MSc Strict Language", fieldSlug: "data-science", minGpa: { value: 2.0, scale: 4 }, ielts: 8.0, ieltsSoft: true });
await verifyAll(o11);
const d11 = await computeDecision(db, stu, o11);
check("F11 soft IELTS requirement does not block eligibility", d11.eligibility === "Eligible");
check("F11 but does lower Language fit", d11.fit.Language.band !== "High");

// F12: English-medium claim without a test -> language Medium or better, not Low
await setEnglishMedium(db, stu, eduId, true);
const o12 = await makeOpportunity({ title: "MSc EMI Accepted", fieldSlug: "data-science", ielts: 6.5, ieltsSoft: true });
await verifyAll(o12);
const d12 = await computeDecision(db, stu, o12);
check("F12 English-taught degree without a test scores Medium+, not Low", d12.fit.Language.band !== "Low", d12.fit.Language.band);

// F13: full-only preference vs no funding -> Funding Low
await setPreferences(db, stu, { fundingPref: "full_only" });
const o13 = await makeOpportunity({ title: "MSc No Funding", fieldSlug: "data-science" });
await verifyAll(o13);
check("F13 full-only preference against no funding -> Funding Low", (await computeDecision(db, stu, o13)).fit.Funding.band === "Low");
await setPreferences(db, stu, { fundingPref: "full_pref" });

// F14/F15: geography
const o14 = await makeOpportunity({ title: "MSc In Hungary", fieldSlug: "data-science", countryIso2: "HU" });
await verifyAll(o14);
check("F14 country not in preferences -> Geographic Low", (await computeDecision(db, stu, o14)).fit.Geographic.band === "Low");
await setPreferences(db, stu, { anywhere: true });
check("F15 anywhere set -> Geographic High even for an unlisted country", (await computeDecision(db, stu, o14)).fit.Geographic.band === "High");
await setPreferences(db, stu, { anywhere: false });

// F16/F17: unverified funding is never deducted, verified funding is
const o16 = await makeOpportunity({ title: "MSc Partial Unverified", fieldSlug: "data-science", tuition: 9000, funding: "partial", fundingAmount: 6000 });
const d16 = await computeDecision(db, stu, o16);
check("F16 unverified funding is not deducted from cost", d16.netCostEur === 9000, String(d16.netCostEur));
const o17 = await makeOpportunity({ title: "MSc Partial Verified", fieldSlug: "data-science", tuition: 9000, funding: "partial", fundingAmount: 6000 });
await verifyAll(o17);
const d17 = await computeDecision(db, stu, o17);
check("F17 verified funding is deducted", d17.netCostEur === 3000, String(d17.netCostEur));

// F18/F19/F20
const o18 = await makeOpportunity({ title: "MSc Expensive", fieldSlug: "data-science", tuition: 20000 });
check("F18 over budget -> Financial Low", (await computeDecision(db, stu, o18)).fit.Financial.band === "Low");
const o19 = await makeOpportunity({ title: "MSc Agricultural Science X", fieldSlug: "agriculture" });
check("F19 unrelated field -> Academic Low", (await computeDecision(db, stu, o19)).fit.Academic.band === "Low");
const o20 = await makeOpportunity({ title: "MSc Data Science Exact", fieldSlug: "data-science" });
check("F20 field the student picked directly -> Academic High", (await computeDecision(db, stu, o20)).fit.Academic.band === "High");

// Ranking invariant
const notEligible = await computeDecision(db, stu, o2);   // GPA below, verified
const eligible = await computeDecision(db, stu, o1);
check("R01 Not Eligible never outranks Eligible", notEligible.rankKey < eligible.rankKey, `${notEligible.rankKey} vs ${eligible.rankKey}`);

// --- Persistence & dashboard ---
await saveDecision(db, eligible);
check("decision persists and can be re-read", (await q(`select eligibility from decision_results where user_id=$1 and opportunity_id=$2`, [stu, o1]))[0].eligibility === "Eligible");
await saveDecision(db, notEligible);
const dash = await dashboardFor(db, stu, 5);
check("dashboard ranks eligible opportunities above not-eligible ones", dash[0].eligibility !== "Not Eligible" || dash.every((d: any) => d.eligibility === "Not Eligible"));
check("re-saving the same pair updates in place, not duplicates", (await q(`select count(*)::int c from decision_results where user_id=$1 and opportunity_id=$2`, [stu, o1]))[0].c === 1);

// --- recomputeUser sweeps every active opportunity and queues nothing itself ---
const before = (await q(`select count(*)::int c from decision_results where user_id=$1`, [stu]))[0].c;
const swept = await recomputeUser(db, stu);
check("recomputeUser touches every active opportunity", swept >= 15);
check("recompute stores a result for each", (await q(`select count(*)::int c from decision_results where user_id=$1`, [stu]))[0].c >= before);

// --- profile edits enqueue a recompute job (wired end to end) ---
const jobsBefore = (await q(`select count(*)::int c from jobs where queue='decision'`))[0].c;
await setPreferences(db, stu, { maxAnnualTotalEur: 5000 });
check("editing preferences queues a decision job", (await q(`select count(*)::int c from jobs where queue='decision'`))[0].c === jobsBefore + 1);
await claim(db, "decision");

// --- Pathway engine ---
const goal = await makeOpportunity({ title: "MSc AI Unreachable", fieldSlug: "artificial-intelligence", minGpa: { value: 4.8, scale: 5 } });
await verifyAll(goal);
check("goal opportunity is genuinely not eligible", (await computeDecision(db, stu, goal)).eligibility === "Not Eligible");
const routes = await findPathways(db, stu, goal);
check("pathway engine finds alternatives", routes.length > 0);
check("every route is itself eligible or potentially eligible", routes.every(r => r.decision.eligibility === "Eligible" || r.decision.eligibility === "Potentially Eligible"));
check("routes are grouped and explain themselves", routes.every(r => r.why.length > 0 && (r.group === "same_goal" || r.group === "related_program")));
check("no route claims to be the same, unreachable goal", !routes.some(r => r.opportunityId === goal));

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
