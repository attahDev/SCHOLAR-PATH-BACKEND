import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { recordVerification } from "../src/catalog/verification.js";
import { setPersonal, setStatus } from "../src/profile/onboarding.js";
import { addEducation } from "../src/profile/education.js";
import { recordGpa, saveCourses } from "../src/profile/gpa.js";
import { addLanguageTest, setEnglishMedium } from "../src/profile/language.js";
import { setPreferences, setFieldPreferences, setLocationPreferences } from "../src/profile/preferences.js";
import { computeDecision, recomputeUser, dashboardFor } from "../src/decision/engine.js";
import { findPathways } from "../src/decision/pathways.js";
import { newMatchAlerts } from "../src/notify/triggers.js";
import { ukPct } from "../src/decision/grades.js";

let bad = 0, total = 0, n = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const admin = (await q(`insert into users (email, role) values ('adm@x.com','admin') returning id`))[0].id as string;
const inDays = (d: number) => new Date(Date.now() + d * 864e5).toISOString().slice(0, 10);

interface S {
  cit?: string | null; level?: string; status?: string; field?: string; gpa?: [number, number] | null;
  ielts?: number; toefl?: number; english?: boolean; courses?: string[] | null; target?: string | null;
  fields?: string[]; excludeFields?: string[]; preferred?: string[]; acceptable?: string[]; excluded?: string[];
  anywhere?: boolean; budget?: number | null; funding?: string; inst?: string;
}
async function student(s: S = {}) {
  n++;
  const u = (await q(`insert into users (email, role) values ($1,'student') returning id`, [`s${n}@x.com`]))[0].id as string;
  const cit = s.cit === undefined ? "NG" : s.cit;
  await setPersonal(db, u, { fullName: "Test", ...(cit ? { citizenshipCountryId: (await q(`select id from countries where iso2=$1`, [cit]))[0].id } : {}) });
  await setStatus(db, u, "final_year_undergraduate");
  const edu = await addEducation(db, u, { institutionName: "Uni", institutionCountryIso2: s.inst ?? "NG", degreeLevel: (s.level ?? "bachelor") as any, fieldSlug: s.field ?? "computer-science", status: (s.status ?? "enrolled") as any });
  if (s.courses !== null) await saveCourses(db, u, edu, (s.courses ?? ["calculus", "linear_algebra", "programming", "databases"]).map(c => ({ name: c, credits: 3, grade: "A", gradePoint: 5, subjectSlug: c })));
  if (s.gpa !== null) { const [v, sc] = s.gpa ?? [4.0, 5]; await recordGpa(db, u, edu, v, sc, "entered"); }
  const ielts = s.ielts === undefined && s.toefl === undefined && !s.english ? 7.0 : s.ielts;
  if (ielts != null) await addLanguageTest(db, u, { type: "ielts", overall: ielts });
  if (s.toefl != null) await addLanguageTest(db, u, { type: "toefl", overall: s.toefl });
  if (s.english) await setEnglishMedium(db, u, edu, true);
  await setPreferences(db, u, {
    ...(s.target === null ? {} : { targetDegreeLevel: s.target ?? "master" }), fundingPref: s.funding ?? "no_preference",
    ...(s.budget === null ? {} : { maxAnnualTotalEur: s.budget ?? 12000 }), anywhere: !!s.anywhere });
  await setFieldPreferences(db, u, s.fields ?? ["data-science"], "primary");
  if (s.excludeFields?.length) await setFieldPreferences(db, u, s.excludeFields, "excluded");
  const pref = s.preferred ?? (s.anywhere ? [] : ["DE"]);
  if (pref.length) await setLocationPreferences(db, u, pref, "preferred");
  if (s.acceptable?.length) await setLocationPreferences(db, u, s.acceptable, "acceptable");
  if (s.excluded?.length) await setLocationPreferences(db, u, s.excluded, "excluded");
  return u;
}

type V = "verified" | "unverified" | "conflicting";
interface R { kind: string; operator?: string; value: any; strictness?: string; v?: V }
interface O {
  title?: string; field?: string; country?: string; level?: string; tuition?: number; reqs?: R[]; deadline?: string;
  rolling?: boolean; funding?: { type: string; amount: number; verified?: boolean }; sponsored?: boolean; closedAfter?: boolean;
}
async function opp(o: O = {}) {
  n++;
  const extracted: any = {
    type: "program", title: o.title ?? `Opp ${n}`, degreeLevel: o.level ?? "master", fieldSlug: o.field ?? "data-science",
    university: { name: `Uni ${n}`, countryIso2: o.country ?? "DE" }, source: { url: `https://t${n}.example.edu`, type: "university" },
    program: { durationMonths: 24, tuitionAmount: o.tuition ?? 1000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
    requirements: (o.reqs ?? []).map(r => ({ kind: r.kind, operator: r.operator ?? ">=", value: r.value, ...(r.strictness ? { strictness: r.strictness } : {}) })),
    deadlines: [{ type: "admission", ...(o.rolling ? { rolling: true } : { closesOn: o.deadline ?? inDays(120) }) }],
  };
  let id: number;
  try { id = (await publishStaged(db, (await stageRecord(db, { origin: "manual", extracted })).id, admin)).opportunityId as number; }
  catch (e: any) { console.log("STAGE ERROR", JSON.stringify(e.details ?? e.errors ?? e.message), JSON.stringify(extracted).slice(0, 300)); throw e; }
  if (o.funding) await q(`insert into scholarship_details (opportunity_id, funding_type, amount, currency, amount_period, covers_tuition, covers_living) values ($1,$2,$3,'EUR','year',true,true)`, [id, o.funding.type, o.funding.amount]);
  if (o.sponsored) await q(`update opportunities set sponsored=true, sponsor_label='Sponsored' where id=$1`, [id]);
  const rows = await q(`select id from requirements where opportunity_id=$1 order by id`, [id]);
  for (let i = 0; i < rows.length; i++) {
    const v = o.reqs![i].v ?? "unverified";
    if (v !== "unverified") await recordVerification(db, { adminId: admin, entityType: "requirement", entityId: rows[i].id, fieldName: "value", status: v === "verified" ? "verified" : "conflicting" });
  }
  if (o.funding?.verified) await recordVerification(db, { adminId: admin, entityType: "opportunity", entityId: id, fieldName: "funding", status: "verified" });
  await activate(db, id, admin);
  if (o.closedAfter) await q(`update deadlines set closes_on = $2::date where opportunity_id=$1`, [id, inDays(-10)]);
  return id;
}
const dec = async (s: S, o: O) => computeDecision(db, await student(s), await opp(o));
const gpa = (value: number, scale: number, v: V = "verified"): R => ({ kind: "min_gpa", value: { value, scale }, v });

const eligCases: Array<[string, S, O, string]> = [
  ["L01 GPA met on verified data", {}, { reqs: [gpa(2.0, 4)] }, "Eligible"],
  ["L02 GPA below on verified data", {}, { reqs: [gpa(4.5, 5)] }, "Not Eligible"],
  ["L03 GPA below on unverified data but nationality met", {}, { reqs: [gpa(4.5, 5, "unverified"), { kind: "eligible_nationalities", operator: "in", value: { countryIso2: ["NG"] }, v: "verified" }] }, "Potentially Eligible"],
  ["L04 GPA below on unverified data alone", {}, { reqs: [gpa(4.5, 5, "unverified")] }, "Unknown"],
  ["L05 within the indicative margin", {}, { reqs: [gpa(8.0, 10)] }, "Unknown"],
  ["L06 conflicting requirement", {}, { reqs: [gpa(2.0, 4, "conflicting")] }, "Unknown"],
  ["L07 prerequisites with no course data", { courses: null }, { reqs: [gpa(2.0, 4), { kind: "prerequisite_subjects", operator: "has", value: { subjects: ["calculus", "linear_algebra", "programming"] }, v: "verified" }] }, "Potentially Eligible"],
  ["L08 prerequisite clearly missing", { courses: ["calculus"] }, { reqs: [gpa(2.0, 4), { kind: "prerequisite_subjects", operator: "has", value: { subjects: ["calculus", "linear_algebra"] }, v: "verified" }] }, "Not Eligible"],
  ["L09 English-taught degree, acceptance unconfirmed", { ielts: undefined, english: true }, { reqs: [gpa(2.0, 4), { kind: "ielts_min", value: { overall: 6.5 }, v: "unverified" }] }, "Potentially Eligible"],
  ["L10 IELTS below on verified data", { ielts: 6.0 }, { reqs: [{ kind: "ielts_min", value: { overall: 6.5 }, v: "verified" }] }, "Not Eligible"],
  ["L11 IELTS below but soft", { ielts: 6.0 }, { reqs: [gpa(2.0, 4), { kind: "ielts_min", value: { overall: 6.5 }, strictness: "soft", v: "verified" }] }, "Eligible"],
  ["L12 fully funded but nationality excluded", {}, { funding: { type: "full", amount: 11000, verified: true }, reqs: [{ kind: "eligible_nationalities", operator: "not_in", value: { countryIso2: ["NG"] }, v: "verified" }] }, "Not Eligible"],
  ["L13 nationality on the list", {}, { reqs: [gpa(2.0, 4), { kind: "eligible_nationalities", operator: "in", value: { countryIso2: ["NG", "GH"] }, v: "verified" }] }, "Eligible"],
  ["L14 no citizenship on file", { cit: null }, { reqs: [{ kind: "eligible_nationalities", operator: "in", value: { countryIso2: ["NG"] }, v: "verified" }] }, "Unknown"],
  ["L15 needs a master's, holds only an unfinished bachelor", {}, { reqs: [{ kind: "min_degree_level", operator: ">=", value: { value: "master" }, v: "verified" }] }, "Not Eligible"],
  ["L16 needs a bachelor's, holds one", { status: "completed" }, { reqs: [{ kind: "min_degree_level", operator: ">=", value: { value: "bachelor" }, v: "verified" }] }, "Eligible"],
  ["L17 needs a bachelor's, still in final year", {}, { reqs: [{ kind: "min_degree_level", operator: ">=", value: { value: "bachelor" }, v: "verified" }] }, "Unknown"],
  ["L18 degree field not listed, chosen field is", {}, { reqs: [{ kind: "eligible_degree_fields", operator: "in", value: { fieldSlugs: ["data-science", "artificial-intelligence"] }, v: "verified" }] }, "Not Eligible"],
  ["L19 degree field is listed", {}, { reqs: [{ kind: "eligible_degree_fields", operator: "in", value: { fieldSlugs: ["computer-science"] }, v: "verified" }] }, "Eligible"],
  ["L20 IELTS or TOEFL, holds a good IELTS", { ielts: 7.0 }, { reqs: [{ kind: "ielts_min", value: { overall: 6.5 }, v: "verified" }, { kind: "toefl_min", value: { overall: 90 }, v: "verified" }] }, "Eligible"],
  ["L21 IELTS or TOEFL, weak IELTS and no TOEFL", { ielts: 6.0 }, { reqs: [{ kind: "ielts_min", value: { overall: 6.5 }, v: "verified" }, { kind: "toefl_min", value: { overall: 90 }, v: "verified" }] }, "Unknown"],
  ["L22 IELTS or TOEFL, both below", { ielts: 6.0, toefl: 70 }, { reqs: [{ kind: "ielts_min", value: { overall: 6.5 }, v: "verified" }, { kind: "toefl_min", value: { overall: 90 }, v: "verified" }] }, "Not Eligible"],
  ["L23 no stated requirements", {}, { reqs: [] }, "Unknown"],
];
for (const [name, s, o, want] of eligCases) { const d = await dec(s, o); check(name + ` -> ${want}`, d.eligibility === want, d.eligibility); }

const ex = async (name: string, s: S, o: O, want: string | null) => { const d = await dec(s, o); check(name + ` -> ${want ?? "not excluded"}`, d.excludedReason === want, String(d.excludedReason)); return d; };
const dx = await ex("L24 country the student excludes", { excluded: ["DE"] }, {}, "country");
check("L24b excluded results sort below everything", Number(dx.rankKey) === -1000);
await ex("L25 field the student excludes", { excludeFields: ["data-science"] }, {}, "field");
await ex("L26 bachelor program for a master's seeker", {}, { level: "bachelor" }, "degree_level");
await ex("L27 no target level set", { target: null }, { level: "bachelor" }, null);
await ex("L28 application window closed", {}, { closedAfter: true }, "deadline_passed");
await ex("L29 rolling intake is never closed", {}, { rolling: true, closedAfter: true }, null);

const living = async (iso: string) => (await q(`select l.min_eur, l.mid_eur from country_living_costs l join countries c on c.id=l.country_id where c.iso2=$1`, [iso]))[0];
const de = await living("DE");
const deMin = Number(de.min_eur), deMid = Number(de.mid_eur);
const dFin = await dec({ budget: 12000 }, { tuition: 30000 });
check("L30 cost well over budget -> Financial Low", dFin.fit.Financial.band === "Low", JSON.stringify(dFin.fit.Financial));
const dEasy = await dec({ budget: Math.ceil(deMid + 1000 + 500) }, { tuition: 1000 });
check("L30a mid estimate within budget -> Financial High", dEasy.fit.Financial.band === "High", JSON.stringify(dEasy.fit.Financial));
const dTight = await dec({ budget: Math.ceil(deMin + 1000 + 200) }, { tuition: 1000 });
check("L30b only the minimum fits -> Financial Medium, a tight budget", dTight.fit.Financial.band === "Medium" && dTight.fit.Financial.score === 62, JSON.stringify(dTight.fit.Financial));
const dShort = await dec({ budget: Math.floor(deMin + 1000 - 500) }, { tuition: 1000 });
check("L30c even the minimum is over budget -> Financial Low", dShort.fit.Financial.band === "Low", JSON.stringify(dShort.fit.Financial));
check("L30d the tight case says so in the evidence", dTight.evidence.some(e => e.polarity === "warning" && /to €/.test(e.text)));
check("L31 no budget and no funds -> Financial not enough data", (await dec({ budget: null }, {})).fit.Financial.score === null);
const dFull = await dec({}, { tuition: 9000, funding: { type: "full", amount: 40000, verified: true } });
check("L32 verified full funding brings cost to zero", dFull.netCostEur === 0 && dFull.netCostMinEur === 0 && dFull.fit.Financial.band === "High", String(dFull.netCostEur));
const dUnv = await dec({}, { tuition: 9000, funding: { type: "full", amount: 40000 } });
check("L33 unverified funding does not reduce cost", dUnv.netCostEur === 9000 + deMid && dUnv.netCostMinEur === 9000 + deMin, `${dUnv.netCostMinEur} ${dUnv.netCostEur}`);
check("L34 country living data gives an estimated range", dUnv.costBasis === "estimated" && dUnv.evidence.some(e => /tuition plus estimated living costs/.test(e.text)));
await q(`delete from country_living_costs where country_id = (select id from countries where iso2='FI')`);
const dNone = await dec({ preferred: ["FI"] }, { country: "FI", tuition: 1000 });
check("L34b a country with no living data is labelled tuition only", dNone.costBasis === "tuition_only" && dNone.netCostEur === 1000 && dNone.evidence.some(e => /living costs not included/.test(e.text)));
const own = await opp({ country: "FI", tuition: 1000 });
await q(`insert into cost_estimates (country_id, opportunity_id, component, amount_eur) select (select id from countries where iso2='FI'), $1::int, 'accommodation', 6000 union all select (select id from countries where iso2='FI'), $1::int, 'food', 3000`, [own]);
const dOwn = await computeDecision(db, await student({ preferred: ["FI"] }), own);
check("L35 opportunity-specific living costs are summed and win", dOwn.netCostEur === 10000 && dOwn.netCostMinEur === 10000 && dOwn.costBasis === "full", `${dOwn.netCostEur} ${dOwn.costBasis}`);
const range = await living("NG");
check("L35b every country has a range with min below mid", Number(range.min_eur) < Number(range.mid_eur) && (await q(`select count(*)::int c from countries c left join country_living_costs l on l.country_id=c.id where l.country_id is null and c.iso2 not in ('FI')`))[0].c === 0);

const geo = async (s: S) => (await dec(s, {})).fit.Geographic.score;
check("L36 preferred country scores 100", (await geo({ preferred: ["DE"] })) === 100);
check("L37 acceptable country scores 70", (await geo({ preferred: ["NL"], acceptable: ["DE"] })) === 70);
check("L38 neutral country scores 40", (await geo({ preferred: ["NL"] })) === 40);
check("L39 anywhere scores 100", (await geo({ anywhere: true })) === 100);
check("L40 no location preference -> not enough data", (await geo({ preferred: [], anywhere: false })) === null);
check("L41 no language requirement -> not enough data", (await dec({}, {})).fit.Language.score === null);
check("L42 language fit takes the better of the accepted tests", (await dec({ ielts: 7.0 }, { reqs: [{ kind: "ielts_min", value: { overall: 6.5 } }, { kind: "toefl_min", value: { overall: 100 } }] })).fit.Language.band === "High");

const wText = async (s: S, o: O) => (await dec(s, o)).evidence.map(e => e.text).join(" | ");
check("L43 evidence says chosen field when it is", /chosen fields/.test(await wText({ fields: ["data-science"] }, { field: "data-science" })));
check("L44 evidence admits a weak field match", /Not closely related/.test(await wText({ fields: ["data-science"] }, { field: "agriculture" })));
check("L44b evidence credits the degree background", /degree background/.test(await wText({ fields: ["agriculture"], field: "computer-science" }, { field: "data-science" })));

const sA = await student({ preferred: ["NL"], budget: 3000 });
const strong = await opp({ country: "DE", tuition: 30000, reqs: [gpa(2.0, 4)] });
const sB = sA;
const potential = await opp({ country: "NL", tuition: 500, reqs: [gpa(4.5, 5, "unverified"), { kind: "eligible_nationalities", operator: "in", value: { countryIso2: ["NG"] }, v: "verified" }] });
const dS = await computeDecision(db, sB, strong), dP = await computeDecision(db, sB, potential);
check("L45 Eligible with weak fit still outranks Potentially Eligible with strong fit", dS.eligibility === "Eligible" && dP.eligibility === "Potentially Eligible" && dS.rankKey > dP.rankKey, `${dS.rankKey} ${dP.rankKey}`);

const su = await student({});
const org = await opp({ reqs: [gpa(2.0, 4)] }), spo = await opp({ reqs: [gpa(2.0, 4)], sponsored: true });
const dO = await computeDecision(db, su, org), dSp = await computeDecision(db, su, spo);
check("L46 sponsored ranks exactly like organic", dO.eligibility === dSp.eligibility && Number(dO.rankKey) === Number(dSp.rankKey), `${dO.rankKey} ${dSp.rankKey}`);

const cfg = (await q(`select value from matching_config where key='weights' and active`))[0].value;
const sc = dO.fit;
const parts: Array<[number | null, number]> = [[sc.Academic.score, cfg.academic + cfg.course], [sc.Geographic.score, cfg.geographic], [sc.Financial.score, cfg.financial], [sc.Funding.score, cfg.funding], [sc.Language.score, cfg.language]];
const use = parts.filter(p => p[0] != null) as Array<[number, number]>;
const expect = 3000 + use.reduce((t, [x, w]) => t + x * w, 0) / use.reduce((t, [, w]) => t + w, 0) + 5;
check("L47 rank key is the configured weighted average plus bonuses", Math.abs(Number(dO.rankKey) - expect) < 0.01, `${dO.rankKey} vs ${expect}`);

const dNear = await computeDecision(db, su, await opp({ deadline: inDays(7), reqs: [gpa(2.0, 4)] }));
const dFar = await computeDecision(db, su, await opp({ deadline: inDays(100), reqs: [gpa(2.0, 4)] }));
check("L48 an approaching deadline adds the urgency bonus", Math.abs(Number(dNear.rankKey) - Number(dFar.rankKey) - 4) < 0.01, `${dNear.rankKey} ${dFar.rankKey}`);

const dv = await computeDecision(db, su, await opp({ reqs: [gpa(2.0, 4)] }));
const du = await computeDecision(db, su, await opp({ reqs: [gpa(2.0, 4, "unverified")] }));
check("L49 unverified data lowers the tier, verified data earns the bonus", dv.eligibility === "Eligible" && du.eligibility === "Potentially Eligible" && Number(dv.rankKey) > Number(du.rankKey) + 900);

const sd = await student({ excluded: ["SE"] });
const hidden = await opp({ country: "SE" }), shown = await opp({ country: "DE", reqs: [gpa(2.0, 4)] });
await recomputeUser(db, sd);
const board = (await dashboardFor(db, sd, 100)).map((r: any) => r.opportunity_id);
check("L50 dashboard hides excluded opportunities", !board.includes(hidden) && board.includes(shown));
check("L51 pathways skip excluded opportunities", !(await findPathways(db, sd, shown)).some(r => r.opportunityId === hidden));
await newMatchAlerts(db, sd);
check("L52 alerts skip excluded opportunities", (await q(`select count(*)::int c from notifications where user_id=$1 and entity_id=$2`, [sd, String(hidden)]))[0].c === 0);
check("L53 alerts still reach the eligible one", (await q(`select count(*)::int c from notifications where user_id=$1 and entity_id=$2`, [sd, String(shown)]))[0].c > 0);

const gp = async (s: S, r: R) => (await dec(s, { reqs: [r] })).eligibilityDetail[0].outcome;
const need = (value: number, scale: number): R => ({ kind: "min_gpa", value: { value, scale }, v: "verified" });
check("G01 Nigerian 4.8/5 clears a 3.5/4.0 minimum", (await gp({ gpa: [4.8, 5] }, need(3.5, 4))) === "met");
check("G02 Nigerian 4.0/5 clears a 3.0/4.0 minimum", (await gp({ gpa: [4.0, 5] }, need(3.0, 4))) === "met");
check("G03 Nigerian 3.5/5 sits on a 3.0/4.0 minimum, only indicative", (await gp({ gpa: [3.5, 5] }, need(3.0, 4))) === "unknown");
check("G04 Nigerian 3.0/5 is below a 3.0/4.0 minimum", (await gp({ gpa: [3.0, 5] }, need(3.0, 4))) === "unmet");
check("G05 Nigerian 2.0/5 is well below a 3.0/4.0 minimum", (await gp({ gpa: [2.0, 5] }, need(3.0, 4))) === "unmet");
check("G06 Nigerian 4.2/5 against a 70 percent minimum is too close to call", (await gp({ gpa: [4.2, 5] }, need(70, 100))) === "unknown");
check("G07 same scale compares directly with no margin", (await gp({ gpa: [3.2, 5] }, need(3.0, 5))) === "met" && (await gp({ gpa: [2.9, 5] }, need(3.0, 5))) === "unmet");
check("G08 an unmapped scale falls back to the ratio", (await gp({ gpa: [4.0, 5] }, need(6, 10))) === "met" && (await gp({ gpa: [2.0, 5] }, need(6, 10))) === "unmet");
check("G09 Ghana 3.4/4 falls just short of a US 3.5/4 minimum when scales match", (await gp({ gpa: [3.4, 4], inst: "GH" }, need(3.5, 4))) === "unmet");
check("G10 Kenya 3.2/4 against a 3.0/4.33 minimum", (await gp({ gpa: [3.2, 4], inst: "KE" }, need(3.0, 4.33))) === "met");
const ng = await ukPct(db, "NG", 4.5, 5), us = await ukPct(db, null, 3.5, 4);
check("G11 a Nigerian first and a US 3.5 both land on the first-class line", ng === 70 && us === 70, `${ng} ${us}`);
check("G12 the Nigerian 2:1 and 2:2 lines are 60 and 50", (await ukPct(db, "NG", 3.5, 5)) === 60 && (await ukPct(db, "NG", 2.4, 5)) === 50);
check("G13 a country-specific scale wins over the default", (await ukPct(db, "KE", 2.0, 4)) === 50 && (await ukPct(db, "FR", 2.0, 4)) === 40);
check("G14 values above the scale are clamped, not extrapolated", (await ukPct(db, null, 5, 4)) === 85);
check("G15 an unmapped scale gives no conversion", (await ukPct(db, null, 6, 10)) === null);

check("G16 Uganda 4.0/5 is a high 2:1 and falls short of a US 3.5/4.0", (await gp({ gpa: [4.0, 5], inst: "UG" }, need(3.5, 4))) === "unmet");
check("G17 Uganda 4.6/5 clears a US 3.5/4.0", (await gp({ gpa: [4.6, 5], inst: "UG" }, need(3.5, 4))) === "met");
check("G18 India 8.5/10 clears a US 3.5/4.0", (await gp({ gpa: [8.5, 10], inst: "IN" }, need(3.5, 4))) === "met");
check("G19 India 7.8/10 sits on a US 3.5/4.0, only indicative", (await gp({ gpa: [7.8, 10], inst: "IN" }, need(3.5, 4))) === "unknown");
check("G20 India 6.0/10 is below a US 3.0/4.0", (await gp({ gpa: [6.0, 10], inst: "IN" }, need(3.0, 4))) === "unmet");
check("G21 Pakistan 3.4/4 against a 70 percent minimum is too close to call", (await gp({ gpa: [3.4, 4], inst: "PK" }, need(70, 100))) === "unknown");
check("G22 South Africa 85 percent clears a 16/20 minimum and 72 percent does not", (await gp({ gpa: [85, 100], inst: "ZA" }, need(16, 20))) === "met" && (await gp({ gpa: [72, 100], inst: "ZA" }, need(16, 20))) === "unmet");
check("G23 each new scale has its own line, not the default", (await ukPct(db, "UG", 3.8, 5)) === 60 && (await ukPct(db, "NG", 3.8, 5)) !== 60 && (await ukPct(db, "ZA", 70, 100)) === 60 && (await ukPct(db, "IN", 6.8, 10)) === 60);

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
