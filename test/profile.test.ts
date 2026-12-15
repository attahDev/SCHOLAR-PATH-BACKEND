import { touchProfile } from "../src/profile/common.js";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { setPersonal, setStatus, advanceStep, isOnboardingComplete, STEPS, fieldsToSkipForStatus } from "../src/profile/onboarding.js";
import { addEducation, listEducation } from "../src/profile/education.js";
import { calculateGpa, saveCourses, recordGpa, gpaHistory, convertGpa } from "../src/profile/gpa.js";
import { addLanguageTest, setEnglishMedium, currentTests } from "../src/profile/language.js";
import { documentStatus, uploadDocument, expireDocuments, DOCUMENT_TYPES } from "../src/profile/documents.js";
import { setPreferences, setFieldPreferences, setLocationPreferences } from "../src/profile/preferences.js";
import { profileCompleteness } from "../src/profile/completeness.js";
import { claim } from "../src/jobs.js";
import { ProfileError } from "../src/profile/common.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const throws = async (fn: () => unknown, code?: string) => Promise.resolve().then(fn).then(() => false, (e: any) => code ? e.code === code : true);
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const user = async (email: string) => (await q(`insert into users (email) values ($1) returning id`, [email]))[0].id as string;

const u = await user("stu@example.com");
check("step defs cover the MVP's 10 onboarding sections", STEPS.length === 10);
check("undergraduate is not forced to give a graduation date", fieldsToSkipForStatus("undergraduate").includes("endYear"));
check("recent graduate is not skipped", !fieldsToSkipForStatus("recent_graduate").includes("endYear"));
await setPersonal(db, u, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
check("profile_version bumps on change", (await q(`select profile_version from user_profiles where user_id=$1`, [u]))[0].profile_version === 2);
await setPersonal(db, u, { city: "Lagos" });
check("a second edit bumps the version again", (await q(`select profile_version, full_name from user_profiles where user_id=$1`, [u]))[0].profile_version === 3);
check("a later partial edit does not erase earlier fields", (await q(`select full_name from user_profiles where user_id=$1`, [u]))[0].full_name === "Ada");
check("profile edits queue a decision recompute", (await q(`select count(*)::int n from jobs where queue='decision'`))[0].n === 1);
await claim(db, "decision"); await claim(db, "decision");
await setStatus(db, u, "undergraduate");
check("invalid status rejected", await throws(() => setStatus(db, u, "astronaut"), "INVALID"));
check("onboarding incomplete before all steps", !(await isOnboardingComplete(db, u)));
for (let i = 1; i <= STEPS.length; i++) await advanceStep(db, u, i);
check("onboarding complete once every step is reached", await isOnboardingComplete(db, u));
await advanceStep(db, u, 3);
check("advancing to an earlier step does not move it backward", (await q(`select onboarding_step from user_profiles where user_id=$1`, [u]))[0].onboarding_step === STEPS.length);

const eduId = await addEducation(db, u, { institutionName: "University of Lagos", institutionCountryIso2: "NG", degreeLevel: "bachelor", fieldSlug: "computer-engineering", status: "enrolled" });
check("in-progress degree accepted with no end year", (await listEducation(db, u))[0].end_year === null);
check("multiple education records supported", (await addEducation(db, u, { institutionName: "Community College", degreeLevel: "secondary", status: "completed", endYear: 2018 }), (await listEducation(db, u)).length === 2));
check("unknown degree level rejected", await throws(() => addEducation(db, u, { institutionName: "X", degreeLevel: "wizardry" }), "INVALID"));

const { gpa } = calculateGpa([{ name: "Programming", credits: 3, grade: "A", gradePoint: 5 }, { name: "Mathematics", credits: 3, grade: "B", gradePoint: 4 }, { name: "Database", credits: 3, grade: "A", gradePoint: 5 }, { name: "Engineering", credits: 2, grade: "B", gradePoint: 4 }]);
check("credit-weighted GPA matches the worked example (4.5454.../5)", Math.abs(gpa - 4.545) < 0.01, String(gpa));
check("calculator rejects zero credits", await throws(() => calculateGpa([{ name: "x", credits: 0, grade: "A", gradePoint: 5 }] as any), "NO_CREDITS"));
const saved = await saveCourses(db, u, eduId, [{ name: "Calculus", credits: 3, grade: "A", gradePoint: 5, subjectSlug: "calculus" }, { name: "Programming", credits: 3, grade: "B", gradePoint: 4, subjectSlug: "programming" }]);
check("saved course GPA is calculated, not entered", (await q(`select source from gpa_records where id=$1`, [saved.gpaRecordId]))[0].source === "calculated");
check("courses map to the subject taxonomy for prerequisite coverage", (await q(`select count(*)::int n from courses where education_id=$1 and subject_id is not null`, [eduId]))[0].n === 2);

const g1 = await recordGpa(db, u, eduId, 3.23, 5, "entered", "second_class_lower");
const g2 = await recordGpa(db, u, eduId, 3.30, 5, "entered", "second_class_lower");
check("GPA history is append-only: old records are superseded, not deleted", (await gpaHistory(db, eduId)).length >= 3 && (await q(`select superseded_by from gpa_records where id=$1`, [g1]))[0].superseded_by === g2);
check("only one current (non-superseded) GPA at a time", (await q(`select count(*)::int n from gpa_records where education_id=$1 and superseded_by is null`, [eduId]))[0].n === 1);
check("GPA above its own scale rejected", await throws(() => recordGpa(db, u, eduId, 6, 5, "entered"), "INVALID"));
check("current_gpa on the listing reflects the latest, not the first, record", (await listEducation(db, u)).find((e: any) => e.id === eduId).current_gpa === "3.300");

const deScale = (await q(`select id from grading_systems where code='de-1-5'`))[0].id;
const conv = await convertGpa(db, g2, deScale);
check("indicative conversion is labelled, not claimed official", conv.method === "indicative" && conv.label.includes("Indicative"));
check("no conversion rule in the seed data claims to be official", conv.method !== "official");
const original = (await q(`select value, scale from gpa_records where id=$1`, [g2]))[0];
check("converting never overwrites the original GPA", original.value === "3.300" && original.scale === "5.000");
check("conversion history is kept alongside the original", (await q(`select count(*)::int n from gpa_conversions where gpa_record_id=$1`, [g2]))[0].n === 1);

await addLanguageTest(db, u, { type: "ielts", overall: 6.5, testDate: "2025-01-10", expiresAt: "2027-01-10" });
check("out-of-range IELTS score rejected", await throws(() => addLanguageTest(db, u, { type: "ielts", overall: 12 }), "INVALID"));
check("unknown test type rejected", await throws(() => addLanguageTest(db, u, { type: "gre" } as any), "INVALID"));
await addLanguageTest(db, u, { type: "toefl", overall: 90, testDate: "2020-01-01", expiresAt: "2022-01-01" });
check("expired test excluded from current tests", (await currentTests(db, u, new Date("2026-01-01"))).every((t: any) => t.type !== "toefl"));
await setEnglishMedium(db, u, eduId, true);
check("English-medium claim recorded per education record", (await q(`select claimed from english_medium_claims where education_id=$1`, [eduId]))[0].claimed === true);

check("all document types get a placeholder row", (await documentStatus(db, u)).length === DOCUMENT_TYPES.length);
check("documents start missing, not assumed absent forever", (await documentStatus(db, u)).find((d: any) => d.type === "cv").status === "missing");
await uploadDocument(db, u, "cv", "s3://bucket/cv.pdf");
check("uploading marks the document present", (await documentStatus(db, u)).find((d: any) => d.type === "cv").status === "uploaded");
await uploadDocument(db, u, "passport", "s3://bucket/passport.pdf", "2026-01-01");
check("expired documents are demoted, not left uploaded", await expireDocuments(db, new Date("2026-06-01")) === 1 && (await documentStatus(db, u)).find((d: any) => d.type === "passport").status === "expired");
check("unknown document type rejected", await throws(() => uploadDocument(db, u, "diploma_of_wizardry", "x"), "INVALID"));

await setPreferences(db, u, { targetDegreeLevel: "master", fundingPref: "full_pref", maxAnnualTotalEur: 10000, anywhere: false });
check("invalid funding preference rejected", await throws(() => setPreferences(db, u, { fundingPref: "bribery" }), "INVALID"));
await setFieldPreferences(db, u, ["artificial-intelligence", "data-science"], "primary");
check("unknown field slug rejected", await throws(() => setFieldPreferences(db, u, ["basket-weaving"], "primary"), "NOT_FOUND"));
await setLocationPreferences(db, u, ["DE", "NL", "SE", "FI", "RO"], "preferred");
check("unknown country rejected", await throws(() => setLocationPreferences(db, u, ["ZZ"], "preferred"), "NOT_FOUND"));
check("field preferences round-trip", (await q(`select count(*)::int n from pref_fields where user_id=$1 and role='primary'`, [u]))[0].n === 2);

const c1 = await profileCompleteness(db, u);
check("completeness score is between 0 and 100", c1.percent > 0 && c1.percent <= 100);
check("missing sections list actionable next steps", c1.missing.every((m: any) => m.gain > 0 && m.label.length > 0));
await uploadDocument(db, u, "transcript", "s3://x"); await uploadDocument(db, u, "degree_certificate", "s3://y");
const c2 = await profileCompleteness(db, u);
check("uploading the remaining core documents raises completeness", c2.percent > c1.percent);
check("a fresh user starts well below 100%", (await profileCompleteness(db, await user("new@example.com"))).percent < 30);

const dd = await user("dedupe@example.com");
await db.query(`delete from jobs`);
await touchProfile(db, dd); await touchProfile(db, dd); await touchProfile(db, dd);
check("repeated profile edits queue one recompute", (await db.query(`select count(*)::int c from jobs where type='recompute_user' and payload->>'userId'=$1 and status='queued'`, [dd])).rows[0].c === 1);
await db.query(`update jobs set status='running'`);
await touchProfile(db, dd);
check("an edit during a running recompute queues another", (await db.query(`select count(*)::int c from jobs where type='recompute_user' and payload->>'userId'=$1 and status='queued'`, [dd])).rows[0].c === 1);

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
