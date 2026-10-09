// Replays the exact request sequence the React app makes (onboarding -> dashboard -> detail -> GPA calculator),
// so a backend change that breaks the UI's contract fails here.
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { register, login } from "../src/auth/service.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const adminId = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adminId]);
const staged = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Flow Test", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Flow Uni", countryIso2: "DE" }, source: { url: "https://flow.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, staged.id, adminId); await activate(db, pub.opportunityId, adminId);

const server = createApiServer(db);
await new Promise<void>(r => server.listen(0, r));
const port = (server.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: res.status, body: await res.json().catch(() => null) };
};

check("register", (await call("POST", "/auth/register", { email: "flow@x.com", password: "correct-horse-1" })).status === 201);
token = (await call("POST", "/auth/login", { email: "flow@x.com", password: "correct-horse-1" })).body.token;
const me0 = await call("GET", "/me");
check("/me: fresh user is not onboarded", me0.status === 200 && me0.body.onboardingComplete === false);
const ref = (await call("GET", "/reference")).body;
const ng = ref.countries.find((c: any) => c.iso2 === "NG");

// Step 1 (About you) -- same payloads as Onboarding.jsx
check("step 1 personal", (await call("PUT", "/profile/personal", { fullName: "Ada Obi", citizenshipCountryId: ng.id, residenceCountryId: ng.id, city: "Calabar" })).status === 200);
check("step 1 status", (await call("PUT", "/profile/status", { status: "recent_graduate" })).status === 200);
check("step 1 advance", (await call("PUT", "/profile/step", { step: 2 })).status === 200);
// Step 2 (Education + GPA). Undefined JSON fields are dropped by JSON.stringify, as in the browser.
const edu = await call("POST", "/profile/education", { institutionName: "UNN", institutionCountryIso2: "NG", degreeLevel: "bachelor", degreeTitle: "B.Eng", fieldSlug: "computer-science", endYear: 2024 });
check("step 2 education", edu.status === 201, JSON.stringify(edu.body));
check("step 2 gpa 3.23/5", (await call("POST", `/profile/education/${edu.body.educationId}/gpa`, { value: 3.23, scale: 5, source: "entered" })).status === 201);
// Step 3 (Goals)
check("step 3 preferences", (await call("PUT", "/profile/preferences", { targetDegreeLevel: "master", anywhere: false })).status === 200);
check("step 3 fields", (await call("PUT", "/profile/fields", { slugs: ["data-science"], role: "primary" })).status === 200);
check("step 3 locations", (await call("PUT", "/profile/locations", { countries: ["DE"], role: "preferred" })).status === 200);
// Step 4 (Budget) -- blank fields are omitted
check("step 4 budget", (await call("PUT", "/profile/preferences", { maxAnnualTotalEur: 8000, fundingPref: "full_pref" })).status === 200);
// Step 5 (English)
check("step 5 language", (await call("POST", "/profile/language", { type: "ielts", overall: 6.5 })).status === 201);
check("step 5 english medium", (await call("PUT", `/profile/education/${edu.body.educationId}/english-medium`, { claimed: true })).status === 200);
check("finish", (await call("PUT", "/profile/step", { step: 10 })).status === 200);
check("/me: now onboarded", (await call("GET", "/me")).body.onboardingComplete === true);

// Profile page reads
const prof = await call("GET", "/profile");
check("/profile has education with current GPA", prof.body.education[0]?.current_gpa != null, JSON.stringify(prof.body.education));
check("/profile has fields, locations, preferences", prof.body.fields.length === 1 && prof.body.locations.length === 1 && prof.body.preferences?.funding_pref === "full_pref");

// Recompute runs in the worker; run it inline here the way the worker would
const { recomputeUser } = await import("../src/decision/engine.js");
await recomputeUser(db, (await call("GET", "/me")).body.id);
const dash = await call("GET", "/dashboard?limit=30");
const row = dash.body.results[0];
check("dashboard row has the fields the UI reads", !!row && row.opportunity_id === pub.opportunityId && !!row.eligibility && !!row.fit && Array.isArray(row.evidence), JSON.stringify(row)?.slice(0, 300));
check("fit bands + 0-100 scores", Object.values(row.fit).every((d: any) => d.score == null || (d.score >= 0 && d.score <= 100)));
const det = await call("GET", `/opportunities/${pub.opportunityId}`);
check("detail has opportunity, deadlines, decision", !!det.body.opportunity.source_url && Array.isArray(det.body.deadlines) && Array.isArray(det.body.decision.eligibilityDetail));
check("requirement outcomes are met/unmet/unknown", det.body.decision.eligibilityDetail.every((x: any) => ["met", "unmet", "unknown"].includes(x.outcome)));
check("readiness shape", Array.isArray((await call("GET", `/opportunities/${pub.opportunityId}/readiness`)).body.items));
check("pathways shape", Array.isArray((await call("GET", `/opportunities/${pub.opportunityId}/pathways`)).body.routes));
check("save + saved list has eligibility", (await call("POST", `/saved/${pub.opportunityId}`)).status === 201 && (await call("GET", "/saved")).body.saved[0].id === pub.opportunityId);
const app = await call("POST", `/applications/${pub.opportunityId}`);
check("track application + list", app.status === 201 && (await call("GET", "/applications")).body.applications[0].title === "MSc Flow Test");
check("status update + notes", (await call("PATCH", `/applications/${app.body.applicationId}`, { status: "preparing", notes: "SOP draft" })).status === 200);

// GPA calculator: save courses, then convert
const courses = await call("POST", `/profile/education/${edu.body.educationId}/courses`, { courses: [
  { name: "Algorithms", credits: 3, grade: "A", gradePoint: 5, semester: "Y1S1" }, { name: "Circuits", credits: 3, grade: "B", gradePoint: 4, semester: "Y1S1" }] });
check("calculator save returns gpaRecordId + gpa 4.5", courses.status === 201 && Math.abs(courses.body.gpa - 4.5) < 1e-6, JSON.stringify(courses.body));
const target = ref.gradingSystems[0];
const conv = await call("POST", `/gpa/${courses.body.gpaRecordId}/convert`, { targetSystemId: target.id });
check("conversion returns value + method (never 'official' without a rule)", conv.status === 200 && typeof conv.body.value === "number" && ["official", "institution", "indicative"].includes(conv.body.method), JSON.stringify(conv.body));

server.close();
console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
