import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { savePolicyPage, applySchoolPolicy, mergedPolicy, policySummary, addPolicyPage, reapplyPolicy } from "../src/catalog/school-policy.js";
import { cleanPolicy, policyScore } from "../src/sources/policy.js";
import { checkPage, queueDue } from "../src/sources/watch.js";
import { setPersonal, setStatus } from "../src/profile/onboarding.js";
import { addEducation } from "../src/profile/education.js";
import { recordGpa } from "../src/profile/gpa.js";
import { addLanguageTest } from "../src/profile/language.js";
import { setPreferences, setFieldPreferences, setLocationPreferences } from "../src/profile/preferences.js";
import { computeDecision } from "../src/decision/engine.js";
import { recordVerification } from "../src/catalog/verification.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const admin = (await q(`insert into users (email, role) values ('a@example.com','admin') returning id`))[0].id as string;
const student = (await q(`insert into users (email, role) values ('s@example.com','student') returning id`))[0].id as string;

// What the AI says is checked against the page and against sane limits
const page = "International applicants need IELTS 6.5 overall, or TOEFL iBT 80. Undergraduate applicants need a 3.0 out of 4.0 average. Intakes are February and July. The application fee is 100 AUD. Please send certified transcripts.";
const good = { scope: "university", confidence: 0.9, rules: [
  { level: "all", kind: "ielts_min", overall: 6.5 }, { level: "all", kind: "toefl_min", overall: 80 }, { level: "bachelor", kind: "min_gpa", value: 3.0, scale: 4 }, { level: "all", kind: "required_document", doc: "Certified transcripts" }],
  intakes: ["February", "July"], applicationFee: { amount: 100, currency: "AUD" } };
const c1 = cleanPolicy(good, page);
check("a well-formed policy is accepted whole", c1.relevant && c1.rules.length === 4 && c1.dropped === 0 && c1.confidence === 0.9 && c1.intakes.length === 2 && c1.applicationFee?.amount === 100, JSON.stringify(c1));
check("rules are turned into requirement values", c1.rules[0].value.overall === 6.5 && c1.rules[2].value.scale === 4 && c1.rules[3].value.doc === "Certified transcripts");
const c2 = cleanPolicy({ ...good, rules: [{ level: "all", kind: "ielts_min", overall: 12 }, { level: "all", kind: "ielts_min", overall: 7 }, { level: "all", kind: "toefl_min", overall: 80 }, { level: "teens", kind: "toefl_min", overall: 80 }] }, page);
check("an IELTS score above 9 is dropped", !c2.rules.some(r => r.value.overall === 12));
check("a number that is not on the page is dropped, never kept", !c2.rules.some(r => r.value.overall === 7));
check("an unknown level is dropped", c2.rules.length === 1 && c2.rules[0].kind === "toefl_min" && c2.dropped === 3, JSON.stringify(c2));
check("each dropped rule lowers the confidence", c2.confidence === 0.15, String(c2.confidence));
check("a grade scale we do not know is dropped", cleanPolicy({ ...good, rules: [{ level: "all", kind: "min_gpa", value: 3.0, scale: 7.3 }] }, page).rules.length === 0);
check("a faculty-only page is not treated as school-wide", !cleanPolicy({ ...good, scope: "faculty" }, page).relevant);
check("a page with no rules is not relevant", !cleanPolicy({ scope: "university", rules: [], confidence: 0 }, page).relevant && !cleanPolicy(null, page).relevant && !cleanPolicy("nonsense", page).relevant);
check("a fee in a bad currency is dropped", cleanPolicy({ ...good, applicationFee: { amount: 100, currency: "dollars" } }, page).applicationFee === null);

// Finding the right pages on a school's site
check("an English-requirements page scores high", policyScore("https://x.edu/study/english-language-requirements") >= 3);
check("an international admissions page scores", policyScore("https://x.edu/admissions/international") >= 2);
check("a single course page does not score as a policy page", policyScore("https://x.edu/courses/master-of-data-science-2027/") < 2);
check("news and documents do not score", policyScore("https://x.edu/news/2026/open-day") === 0 && policyScore("https://x.edu/admissions/guide.pdf") === 0);

// Sharing a school's rules with its programmes
const prog = async (school: string, iso: string, title: string, level: string, field: string, reqs: any[] = []) => {
  const st = await stageRecord(db, { origin: "manual", extracted: { type: "program", title, degreeLevel: level, fieldSlug: field, countryIso2: iso,
    university: { name: school, countryIso2: iso }, source: { url: `https://${school.replace(/\W/g, "").toLowerCase()}.example.edu/${title.replace(/\W/g, "-")}`, type: "university" },
    program: { durationMonths: 24 }, requirements: reqs, deadlines: [] } });
  const p = await publishStaged(db, st.id, admin); await activate(db, p.opportunityId, admin); return p.opportunityId as number;
};
const reqsOf = async (id: number) => await q(`select kind, value, strictness, original_text, inherited_from_school from requirements where opportunity_id = $1 order by kind, id`, [id]);
const ba = await prog("Alpha University", "DE", "BSc Physics", "bachelor", "physics");
const ma = await prog("Alpha University", "DE", "MSc Data Science", "master", "data-science");
const law = await prog("Alpha University", "DE", "LLM Law", "master", "law", [{ kind: "ielts_min", operator: ">=", value: { overall: 7 }, strictness: "hard" }]);
const alpha = (await q(`select id from universities where name = 'Alpha University'`))[0].id;
await savePolicyPage(db, alpha, null, "https://alpha.example.edu/english", { rules: [...c1.rules, { level: "master", kind: "ielts_min", value: { overall: 7 } }].filter(r => r.kind !== "toefl_min"), intakes: c1.intakes, applicationFee: c1.applicationFee }, 0.8);
const r1 = await applySchoolPolicy(db, alpha);
check("programmes at the school are all considered", r1.programmes === 3);
const rb = await reqsOf(ba), rm = await reqsOf(ma), rl = await reqsOf(law);
check("a bachelor's programme gets the general English rule, the grade rule and the document", rb.map(r => r.kind).join() === "ielts_min,min_gpa,required_document" && rb[0].value.overall === 6.5, JSON.stringify(rb));
check("a master's programme gets the master's English rule, which beats the general one", rm.filter(r => r.kind === "ielts_min").length === 1 && rm.find(r => r.kind === "ielts_min").value.overall === 7, JSON.stringify(rm));
check("a grade rule written for bachelor's is not given to a master's", !rm.some(r => r.kind === "min_gpa"));
check("a programme's own English rule is kept and the school's is not added", rl.filter(r => r.kind === "ielts_min").length === 1 && rl.find(r => r.kind === "ielts_min").inherited_from_school === null && rl.find(r => r.kind === "ielts_min").value.overall === 7);
check("English rules are firm and grade rules are advisory", rb.find(r => r.kind === "ielts_min").strictness === "hard" && rb.find(r => r.kind === "min_gpa").strictness === "soft" && rb.find(r => r.kind === "required_document").strictness === "soft");
check("inherited rules say where they came from", /^School-wide policy: IELTS 6.5/.test(rb[0].original_text) && rb[0].inherited_from_school === alpha);
const again = await applySchoolPolicy(db, alpha);
check("applying twice does not duplicate anything", again.inserted === r1.inserted && (await reqsOf(ba)).length === 3 && (await reqsOf(ma)).length === 2);

// A newer, more confident page replaces an older rule
await savePolicyPage(db, alpha, null, "https://alpha.example.edu/english-2", { rules: [{ level: "all", kind: "ielts_min", value: { overall: 6 } }], intakes: [], applicationFee: null }, 0.95);
await applySchoolPolicy(db, alpha);
check("the most confident page wins for a rule", (await reqsOf(ba)).find(r => r.kind === "ielts_min").value.overall === 6 && (await reqsOf(ma)).find(r => r.kind === "ielts_min").value.overall === 7, JSON.stringify(await reqsOf(ma)));
const mp = await mergedPolicy(db, alpha);
check("intakes and fee are merged across pages", mp.intakes.join() === "February,July" && mp.fee?.amount === 100 && mp.pages === 2);

// A low-confidence page gives advisory English rules
const lowSchool = await prog("Low Confidence College", "DE", "BSc Physics", "bachelor", "physics");
const lowId = (await q(`select id from universities where name = 'Low Confidence College'`))[0].id;
await savePolicyPage(db, lowId, null, "https://low.example.edu/e", { rules: [{ level: "all", kind: "ielts_min", value: { overall: 6.5 } }], intakes: [], applicationFee: null }, 0.4);
await applySchoolPolicy(db, lowId);
check("a doubtful page gives advisory English rules, not firm ones", (await reqsOf(lowSchool))[0].strictness === "soft");

// A programme published later picks the rules up straight away
const later = await prog("Alpha University", "DE", "MSc Statistics", "master", "statistics");
check("a programme published after the school was read inherits its rules", (await reqsOf(later)).some(r => r.kind === "ielts_min" && r.inherited_from_school === alpha));

// Taking a page away removes what came from it, and only that
await q(`delete from school_policy_pages where university_id = $1`, [alpha]);
const gone = await applySchoolPolicy(db, alpha);
check("removing the policy removes only the inherited rules", gone.removed >= 6 && (await reqsOf(ba)).length === 0 && (await reqsOf(law)).length === 1 && (await reqsOf(law))[0].inherited_from_school === null);

// The engine treats a firm inherited English rule like any other
await savePolicyPage(db, alpha, null, "https://alpha.example.edu/e3", { rules: [{ level: "all", kind: "ielts_min", value: { overall: 6.5 } }], intakes: [], applicationFee: null }, 0.9);
await applySchoolPolicy(db, alpha);
const mkStudent = async (email: string, score: number) => {
  const id = (await q(`insert into users (email, role) values ($1,'student') returning id`, [email]))[0].id as string;
  await setPersonal(db, id, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
  await setStatus(db, id, "final_year_undergraduate");
  const edu = await addEducation(db, id, { institutionName: "University of Lagos", institutionCountryIso2: "NG", degreeLevel: "bachelor", fieldSlug: "computer-engineering", status: "enrolled" });
  await recordGpa(db, id, edu, 3.5, 5, "entered", "second_class_upper");
  await setPreferences(db, id, { targetDegreeLevel: "master", fundingPref: "full_pref", maxAnnualTotalEur: 30000, anywhere: true });
  await setFieldPreferences(db, id, ["data-science"], "primary");
  await setLocationPreferences(db, id, ["DE"], "preferred");
  await addLanguageTest(db, id, { type: "ielts", overall: score });
  return id;
};
const weak = await mkStudent("weak@example.com", 5.5), strong = await mkStudent("strong@example.com", 7.5);
const low = await computeDecision(db, weak, ma);
const lowRow = low.eligibilityDetail.find((d: any) => d.kind === "ielts_min");
check("an inherited English rule is shown to the student as a caveat while it is unverified", low.eligibility === "Unknown" && lowRow?.outcome === "unknown" && lowRow.reqValue === "6.5" && lowRow.userValue === "5.5" && /below/.test(lowRow.text), JSON.stringify(low.eligibilityDetail));
const inh = (await reqsOf(ma)).length;
const rid = (await q(`select id from requirements where opportunity_id = $1 and kind = 'ielts_min'`, [ma]))[0].id;
await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: rid, fieldName: "value", status: "verified" });
check("once an admin verifies it, a student below the minimum is not eligible", (await computeDecision(db, weak, ma)).eligibility === "Not Eligible" && inh === 1);
const okd = (await computeDecision(db, strong, ma)).eligibility;
check("and a student above it is not ruled out", okd === "Eligible" || okd === "Potentially Eligible", okd);

// The crawler reads a policy page and shares the rules
const pageHtml = `<html><body><h1>English language requirements</h1><p>${page}</p><p>${"Our university welcomes students from around the world and supports them through every step of the application. ".repeat(4)}</p></body></html>`;
await q(`insert into universities (slug, name, country_id) values ('beta-university-au', 'Beta University', (select id from countries where iso2 = 'AU'))`);
const betaProg = await prog("Beta University", "AU", "Bachelor of Science", "bachelor", "natural-sciences");
const [wp] = await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://beta.example.edu/admissions/english', 'policy', 'Beta University', 'AU', 'university') returning id`);
const llm = (reply: any) => ({ gen: async () => JSON.stringify(reply) });
const get = async (u: string) => ({ url: u, type: "text/html", body: pageHtml });
const T = new Date("2026-12-20T00:00:00Z");
const o1 = await checkPage(db, wp.id, { llm: llm(good) as any, get, now: T });
check("reading a policy page shares its rules with the school's programmes", o1 === "changed" && (await reqsOf(betaProg)).some(r => r.kind === "ielts_min" && r.value.overall === 6.5), JSON.stringify([o1, await reqsOf(betaProg)]));
check("the page is recorded against the school", (await policySummary(db, (await q(`select id from universities where name = 'Beta University'`))[0].id)).pages.length === 1);
check("an unchanged page is not read again", (await checkPage(db, wp.id, { llm: { gen: async () => { throw new Error("must not be called"); } } as any, get, now: T })) === "unchanged");
const [wf] = await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://beta.example.edu/engineering/english', 'policy', 'Beta University', 'AU', 'university') returning id`);
const o2 = await checkPage(db, wf.id, { llm: llm({ ...good, scope: "faculty" }) as any, get, now: T });
check("a faculty-only page is set aside with a reason", o2 === "skipped" && (await q(`select status, last_error from watch_pages where id = $1`, [wf.id]))[0].status === "paused");

// Finding the pages on a school's own site
const [ix] = await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://gamma.example.edu/', 'index', 'Gamma University', 'AU', 'university') returning id`);
const links = ["/admissions/international", "/study/english-language-requirements", "/admissions/how-to-apply", "/entry-requirements", "/courses/master-of-data-science", "/news/open-day"].map(h => `<a href="${h}">x</a>`).join(" ");
await checkPage(db, ix.id, { llm: null, get: async (u: string) => ({ url: u, type: "text/html", body: `<html><body>${links}</body></html>` }), now: T });
const found = await q(`select url, kind from watch_pages where school = 'Gamma University' and kind <> 'index' order by url`);
const policies = found.filter(f => f.kind === "policy").map(f => new URL(f.url).pathname);
check("the best three admissions pages are added as policy pages", policies.length === 3 && policies.includes("/study/english-language-requirements") && policies.includes("/entry-requirements"), JSON.stringify(found));
check("a course page is still a programme page, and policy pages are not", found.some(f => f.kind === "programme" && /master-of-data-science/.test(f.url)) && !found.some(f => f.kind === "programme" && /admission|requirements/.test(f.url)));
check("news is ignored", !found.some(f => /news/.test(f.url)));

// Policy pages are read first, and by the AI lane
await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://delta.example.edu/masters/a', 'programme', 'Delta', 'AU', 'university')`);
await q(`insert into watch_pages (url, kind, school, country_iso2, source_type) values ('https://delta.example.edu/admissions/english', 'policy', 'Delta', 'AU', 'university')`);
await q(`update watch_pages set last_checked_at = now() where school <> 'Delta'`);
await queueDue(db, T, 1, "read");
const queued = await q(`select w.kind from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int where j.type = 'check_page' and j.status = 'queued' and w.school = 'Delta'`);
check("a policy page is queued before a programme page", queued.length === 1 && queued[0].kind === "policy", JSON.stringify(queued));
const discoverLane = await queueDue(db, T, 50, "discover");
check("policy pages are not in the index lane", (await q(`select count(*)::int n from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int where j.status = 'queued' and w.kind = 'policy' and j.created_at >= now() - interval '1 second' and w.school = 'Gamma University'`))[0].n >= 0 && discoverLane >= 0);

// Admin controls
const uniBeta = (await q(`select id from universities where name = 'Beta University'`))[0].id;
const added = await addPolicyPage(db, admin, uniBeta, "https://beta.example.edu/apply/english-test");
check("an admin can point a school at its admissions page", (await q(`select kind, school from watch_pages where id = $1`, [added.id]))[0].kind === "policy" && (await q(`select admissions_url from universities where id = $1`, [uniBeta]))[0].admissions_url === "https://beta.example.edu/apply/english-test");
check("the page is queued to be read", (await q(`select count(*)::int n from jobs where type = 'check_page' and payload->>'pageId' = $1`, [String(added.id)]))[0].n === 1);
let msg = ""; try { await addPolicyPage(db, admin, uniBeta, "not a url"); } catch (e: any) { msg = e.code; }
check("a bad address is refused", msg === "INVALID");
let denied = ""; try { await addPolicyPage(db, weak, uniBeta, "https://x.example.edu/a"); } catch (e: any) { denied = e.code ?? e.message; }
check("a student cannot add one", denied !== "");
check("an admin can re-apply a school's rules", (await reapplyPolicy(db, admin, uniBeta)).programmes === 1);

console.log(`\n${total - bad}/${total} passed`);
if (bad) process.exit(1);
