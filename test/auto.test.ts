import { autoConfig } from "../src/sources/config.js";
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord } from "../src/catalog/staging.js";
import { queueDue } from "../src/sources/watch.js";
import { seedFromList, autoPublish, systemId, targetCountries, seedDue, pickSchools, markSeeded } from "../src/sources/auto.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const list = [
  { name: "Alpha Universität", alpha_two_code: "DE", web_pages: ["https://www.alpha.example.de/"] },
  { name: "Beta Hochschule", alpha_two_code: "DE", web_pages: ["https://beta.example.de/start"] },
  { name: "Gamma Universität", alpha_two_code: "DE", web_pages: ["https://gamma.example.de/"] },
  { name: "Delta University", alpha_two_code: "AT", web_pages: ["https://delta.example.at/"] },
  { name: "No Site", alpha_two_code: "DE", web_pages: [] },
  { name: "Bad Site", alpha_two_code: "DE", web_pages: ["not a url"] },
];
const get = async () => list;

check("target countries default to the launch destinations", (await targetCountries(db)).includes("DE"));
const n1 = await seedFromList(db, { get, countries: ["DE"], per: 2 });
check("each school gets a sitemap and an index watch", n1 === 4, String(n1));
check("sitemap watches are filtered to programme paths", (await q(`select count(*)::int c from watch_pages where kind = 'sitemap' and path_filter like '%master%' and country_iso2 = 'DE'`))[0].c === 2);
const n2 = await seedFromList(db, { get, countries: ["DE"], per: 2 });
check("a second run moves on to new schools and never duplicates", n2 === 2 && (await q(`select count(distinct url)::int c from watch_pages where school is not null`))[0].c === 6, String(n2));
check("schools without a usable link are skipped", (await q(`select count(*)::int c from watch_pages where school in ('No Site','Bad Site')`))[0].c === 0);
check("the country limit is respected", (await seedFromList(db, { get, countries: ["AT"], per: 0 })) === 0);

check("every country except the home market is a target by default", (await targetCountries(db)).length > 150 && !(await targetCountries(db)).includes("NG") && (await targetCountries(db)).includes("BR"));

const sch = (name: string, host: string, state: string | null = null) => ({ name, alpha_two_code: "NG", web_pages: [`https://${host}/`], "state-province": state });
const ng = [sch("Alpha State University", "a.example.ng"), sch("Beta State University", "b.example.ng"), sch("Gamma Polytechnic", "c.example.ng"), sch("Delta College", "d.example.ng"), sch("Epsilon Institute", "e.example.ng")];
const labels = [{ i: 0, state: "Lagos", tier: 1 }, { i: 1, state: "Lagos", tier: 1 }, { i: 2, state: "Kano", tier: 1 }, { i: 3, state: "Ogun", tier: 3 }, { i: 4, state: null, tier: null }];
const llm = { gen: async () => JSON.stringify(labels) };
await seedFromList(db, { get: async () => ng, countries: ["NG"], per: 3, llm });
const picked = (await q(`select school from watch_pages where country_iso2 = 'NG' and kind = 'index' order by id`)).map(r => r.school);
check("top schools come first and states are spread", picked.join("|") === "Alpha State University|Gamma Polytechnic|Beta State University", picked.join("|"));
check("state and tier are stored on the watch", (await q(`select state, tier from watch_pages where url = 'https://c.example.ng/'`))[0].state === "Kano");
await seedFromList(db, { get: async () => ng, countries: ["NG"], per: 3, llm });
check("later runs reach the lower tiers", (await q(`select count(*)::int c from watch_pages where country_iso2 = 'NG' and kind = 'index'`))[0].c === 5);
check("a failing label call falls back to plain order", (await seedFromList(db, { get: async () => [sch("Zeta University", "z.example.ng")], countries: ["NG"], per: 1, llm: { gen: async () => { throw new Error("down"); } } })) === 2);
check("picking spreads across states", pickSchools([1, 2, 3, 4].map(n => ({ u: { name: "S" + n }, origin: "", map: "", state: n < 3 ? "A" : "B", tier: null })), 2).map(x => x.state).join("") === "AB");

for (const [u, sc, c] of [["https://f.example.fr/p1", "S1", "FR"], ["https://f.example.fr/p2", "S1", "FR"], ["https://f.example.fr/p3", "S1", "FR"], ["https://i.example.it/p4", "S2", "IT"]]) await db.query(`insert into watch_pages (url, kind, school, country_iso2) values ($1,'programme',$2,$3)`, [u, sc, c]);
const lanesNow = new Date(Date.now() + 40 * 864e5);
const disc = await queueDue(db, lanesNow, 10000, "discover");
check("the discovery lane only takes sitemaps and index pages", disc > 0 && (await q(`select count(*)::int c from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int where w.kind = 'programme'`))[0].c === 0);
const read = await queueDue(db, lanesNow, 2, "read");
const readUrls = (await q(`select w.url from jobs j join watch_pages w on w.id = (j.payload->>'pageId')::int where w.kind = 'programme' order by w.url`)).map(r => r.url);
check("programme pages are read one school at a time across countries", read === 2 && readUrls.join("|") === "https://f.example.fr/p1|https://i.example.it/p4", readUrls.join("|"));

check("seeding is due until the current settings have been applied", await seedDue(db));
await markSeeded(db);
check("seeding is not due right after a run", !(await seedDue(db)));
check("seeding is not due 10 days later", !(await seedDue(db, new Date(Date.now() + 10 * 864e5))));
check("seeding is due again after the refresh period", await seedDue(db, new Date(Date.now() + (autoConfig.schoolsEveryDays + 1) * 864e5)));

const rec = (title: string, over: any = {}) => ({
  type: "program", title, degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Alpha Universität", countryIso2: "DE" },
  source: { url: `https://www.alpha.example.de/masters/${title.replace(/\W+/g, "-")}`, type: "university" },
  program: { durationMonths: 24, tuitionAmount: 1500, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "ielts_min", operator: ">=", value: { overall: 6.5 } }],
  deadlines: [{ type: "admission", closesOn: "2027-06-01" }], ...over });
const stage = (e: any, c: number) => stageRecord(db, { origin: "scraper", extracted: e, confidence: c });

const a = await stage(rec("MSc Alpha"), 0.9);
const low = await stage(rec("MSc Low"), 0.5);
const third = await stage(rec("MSc Third", { source: { url: "https://blog.example.com/x", type: "third_party" } }), 0.95);
const old = await stage(rec("MSc Old", { deadlines: [{ type: "admission", closesOn: "2020-01-01" }] }), 0.95);
check("test records are valid", a.errors.length === 0 && low.errors.length === 0, JSON.stringify([a.errors, low.errors]));

const r1 = await autoPublish(db);
check("a confident official record goes live", r1.published === 1, JSON.stringify(r1));
check("it is active and still marked unverified", (await q(`select status, verification_status s from opportunities where title = 'MSc Alpha'`))[0].status === "active" && (await q(`select verification_status s from opportunities where title = 'MSc Alpha'`))[0].s === "needs_verification");
check("low confidence waits for review", (await q(`select status from ingestion_staging where id = $1`, [low.id]))[0].status === "pending");
check("a non-official source waits for review", (await q(`select status from ingestion_staging where id = $1`, [third.id]))[0].status === "pending");
check("a listing whose deadlines have all passed is dropped", (await q(`select status from ingestion_staging where id = $1`, [old.id]))[0].status === "rejected");
check("the system account acts and cannot sign in", (await q(`select password_hash from users where id = $1`, [await systemId(db)]))[0].password_hash == null);

await stage(rec("MSc Alpha", { source: { url: "https://www.alpha.example.de/masters/again", type: "university" } }), 0.95);
const r2 = await autoPublish(db);
check("a duplicate is rejected, not published twice", r2.published === 0 && (await q(`select count(*)::int c from opportunities where title = 'MSc Alpha'`))[0].c === 1, JSON.stringify(r2));
check("the audit log records the system actor", (await q(`select count(*)::int c from audit_log where actor_id = $1`, [await systemId(db)]))[0].c >= 2);
check("the system account is created once", (await q(`select count(*)::int c from users where email = 'system@scholarpath.internal'`))[0].c === 1);

console.log(`\n${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
