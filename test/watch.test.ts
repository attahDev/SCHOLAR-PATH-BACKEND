import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { parseRobots, robotsAllows, assertPublic, htmlToText, pageLinks, sitemapLinks, FetchError } from "../src/sources/fetch.js";
import { addPages, checkPage, queueDue, openChanges, resolveChange, diffAgainst } from "../src/sources/watch.js";
import { groundingWarnings } from "../src/sources/extract.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const admin = (await q(`insert into users (email, role) values ('a@example.com','admin') returning id`))[0].id as string;

const robots = parseRobots(`User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$\n\nUser-agent: ScholarPathBot\nDisallow: /blocked`, "ScholarPathBot/1.0");
check("robots uses the group named for our bot", !robotsAllows(robots, "/blocked/x") && robotsAllows(robots, "/private/x"));
const star = parseRobots(`User-agent: *\nDisallow: /private/\nAllow: /private/open\nDisallow: /*.pdf$`, "ScholarPathBot/1.0");
check("robots falls back to the star group", !robotsAllows(star, "/private/a") && robotsAllows(star, "/masters/data"));
check("robots longest rule wins", robotsAllows(star, "/private/open/page"));
check("robots wildcard and end anchor work", !robotsAllows(star, "/files/brochure.pdf") && robotsAllows(star, "/files/brochure.pdf.html"));
check("empty robots allows everything", robotsAllows(parseRobots(""), "/anything"));

let blocked = 0;
for (const u of ["http://localhost/x", "http://127.0.0.1/", "http://10.0.0.5/", "http://192.168.1.1/", "http://169.254.169.254/latest", "http://[::1]/", "ftp://example.com/"])
  try { await assertPublic(new URL(u)); } catch (e) { if (e instanceof FetchError && e.code === "BLOCKED") blocked++; }
check("private and non-web addresses are refused", blocked === 7, String(blocked));

const html = `<html><head><title>x</title><script>var a=1</script><script type="application/ld+json">{"@type":"Course"}</script></head><body><nav><a href="/masters/ds">DS</a> <a href="https://other.edu/x">out</a> <a href="/brochure.pdf">pdf</a> <a href="/masters/ai#top">AI</a></nav><h1>MSc &amp; Data</h1><p>Fee: &euro;1,500</p><table><tr><td>Deadline</td><td>1 June 2027</td></tr></table></body></html>`;
const text = htmlToText(html);
check("html becomes readable text", text.includes("MSc & Data") && text.includes("€1,500") && text.includes("Deadline | 1 June 2027") && !text.includes("var a=1"));
check("structured data is kept", text.includes('"@type":"Course"'));
const links = pageLinks(html, "https://school.example.edu/");
check("links are resolved and de-fragmented", links.includes("https://school.example.edu/masters/ai") && links.includes("https://other.edu/x"));
const sm = sitemapLinks(`<urlset><url><loc>https://s.edu/a</loc></url><url><loc>https://s.edu/b?x=1&amp;y=2</loc></url></urlset>`);
check("sitemap pages are read", sm.pages.length === 2 && sm.pages[1].includes("x=1&y=2") && sm.sitemaps.length === 0);
check("sitemap indexes are read", sitemapLinks(`<sitemapindex><sitemap><loc>https://s.edu/sm1.xml</loc></sitemap></sitemapindex>`).sitemaps.length === 1);

check("a made-up fee is flagged", groundingWarnings({ program: { tuitionAmount: 9999 } }, "Fee: €1,500").length === 1);
check("a real fee and date pass", groundingWarnings({ program: { tuitionAmount: 1500 }, deadlines: [{ closesOn: "2027-06-01" }] }, "Fee: €1,500. Apply by 1 June 2027").length === 0);
check("a made-up deadline is flagged", groundingWarnings({ deadlines: [{ closesOn: "2027-09-15" }] }, "Apply by 1 June 2027").length === 1);

const FILLER = "The programme teaches data engineering, statistics and machine learning through lectures, labs and a master thesis. Students work with industry partners and may study abroad in the third semester. ".repeat(3);
const pageHtml = (extra = "") => `<html><body><h1>MSc Data Science</h1><p>Tuition 1,500 EUR per year. 24 months. Apply by 1 June 2027. ${extra}</p><p>${FILLER}</p></body></html>`;
const rec = (over: any = {}) => JSON.stringify({ relevant: true, confidence: 0.9, record: {
  type: "program", title: "MSc Data Science", degreeLevel: "master", fieldSlug: "data-science", university: { name: "Wrong Name", countryIso2: "FR" },
  program: { durationMonths: 24, tuitionAmount: 1500, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "ielts_min", value: { overall: 6.5 }, originalText: "IELTS 6.5" }, { kind: "min_gpa", value: null }],
  deadlines: [{ type: "admission", closesOn: "2027-06-01" }], ...over } });
let calls = 0, reply = rec();
const llm = { async gen() { calls++; return reply; } };
const pages: Record<string, string | number> = {};
const get = async (url: string) => {
  const v = pages[url];
  if (typeof v === "number") throw new FetchError("HTTP", `HTTP ${v}`, v);
  if (v === undefined) throw new FetchError("NET", "down");
  return { url, type: "text/html", body: v };
};
const T0 = new Date("2026-12-18T00:00:00Z"), day = (n: number) => new Date(T0.getTime() + n * 864e5);

const add = await addPages(db, admin, [
  { url: "https://school.example.edu/masters/ds", school: "Example University", countryIso2: "DE" },
  { url: "not a link" }, { url: "https://x.edu/a", kind: "weird" }, { url: "https://x.edu/b", countryIso2: "ZZ" },
  { url: "https://school.example.edu/masters/ds" }]);
check("pages are added and bad ones explained", add[0].id !== null && add[1].error && add[2].error && add[3].error && add[4].error === "Already watched", JSON.stringify(add));
const id = add[0].id!;

pages["https://school.example.edu/masters/ds"] = pageHtml();
check("a new page is read and staged", await checkPage(db, id, { llm, get, now: T0 }) === "staged");
const st = (await q(`select * from ingestion_staging where origin = 'scraper'`))[0];
check("staged as a scraper record, pending", st && st.status === "pending" && Number(st.extraction_confidence) === 0.9);
check("the admin's school and country override the AI", st.extracted.university.name === "Example University" && st.extracted.university.countryIso2 === "DE");
check("a requirement with no value is dropped", st.extracted.requirements.length === 1 && st.extracted.requirements[0].kind === "ielts_min");
check("source is the school page", st.extracted.source.url === "https://school.example.edu/masters/ds" && st.extracted.source.type === "university");
check("the staged record is valid", st.validation_errors.length === 0, JSON.stringify(st.validation_errors));
check("nothing goes live by itself", (await q(`select count(*)::int c from opportunities`))[0].c === 0);

const before = calls;
check("an unchanged page is not sent to the AI again", await checkPage(db, id, { llm, get, now: day(8) }) === "unchanged" && calls === before);

pages["https://school.example.edu/masters/ds"] = pageHtml("Updated.");
check("a changed page inside the cool-off is skipped", await checkPage(db, id, { llm, get, now: day(1) }) === "skipped");
check("a changed page after the cool-off is read again", await checkPage(db, id, { llm, get, now: day(10) }) === "staged");
check("the pending record is replaced, not duplicated", (await q(`select count(*)::int c from ingestion_staging where origin = 'scraper' and status = 'pending'`))[0].c === 1);

reply = rec({ fieldSlug: "data-science" });
const good = (await q(`select id from ingestion_staging where origin = 'scraper' and status = 'pending'`))[0].id;
const pub = await publishStaged(db, good, admin);
await activate(db, pub.opportunityId, admin);
const dl = (await q(`select id from deadlines where opportunity_id = $1`, [pub.opportunityId]))[0].id;
await db.query(`insert into verification_records (entity_type, entity_id, field_name, status, verified_by) values ('deadline',$1,'closes_on','verified',$2), ('opportunity',$3,'tuition','verified',$2)`, [dl, admin, pub.opportunityId]);
for (const r of (await q(`select id from requirements where opportunity_id = $1`, [pub.opportunityId]))) await db.query(`insert into verification_records (entity_type, entity_id, field_name, status, verified_by) values ('requirement',$1,'value','verified',$2)`, [r.id, admin]);
const { refreshStatus } = await import("../src/catalog/verification.js");
check("the listing is verified before the school changes", await refreshStatus(db, pub.opportunityId) === "verified");

pages["https://school.example.edu/masters/ds"] = pageHtml("New intake.").replace("1 June 2027", "15 March 2027");
reply = rec({ deadlines: [{ type: "admission", closesOn: "2027-03-15" }] });
check("a changed deadline on a live listing is flagged", await checkPage(db, id, { llm, get, now: day(30) }) === "changed");
const ch = await openChanges(db, admin);
check("the change shows before and after", ch.length === 1 && ch[0].diff[0].field === "deadline" && ch[0].diff[0].before[0] === "2027-06-01" && ch[0].diff[0].after[0] === "2027-03-15", JSON.stringify(ch));
check("the deadline drops back to needs verification", (await q(`select verification_status s from opportunities where id = $1`, [pub.opportunityId]))[0].s === "needs_verification");
check("the live record is not rewritten", (await q(`select closes_on::text d from deadlines where opportunity_id = $1`, [pub.opportunityId]))[0].d === "2027-06-01");
check("no second staged record for a live listing", (await q(`select count(*)::int c from ingestion_staging where origin = 'scraper' and status = 'pending'`))[0].c === 0);

pages["https://school.example.edu/masters/ds"] = pageHtml("Third edit.").replace("1 June 2027", "1 April 2027");
reply = rec({ deadlines: [{ type: "admission", closesOn: "2027-04-01" }] });
await checkPage(db, id, { llm, get, now: day(40) });
check("a second change updates the open one", (await openChanges(db, admin)).length === 1 && (await openChanges(db, admin))[0].diff[0].after[0] === "2027-04-01");
await resolveChange(db, admin, ch[0].id, "done", "updated by hand");
check("a change can be resolved", (await openChanges(db, admin)).length === 0);

const d = await diffAgainst(db, pub.opportunityId, JSON.parse(reply).record);
check("tuition changes are caught too", (await diffAgainst(db, pub.opportunityId, { program: { tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" } })).diff[0]?.field === "tuition" && d.diff.length === 1);

const base = JSON.parse(reply).record;
const same2 = await diffAgainst(db, pub.opportunityId, base);
check("unchanged requirements are not flagged", !same2.diff.some((x: any) => x.field === "requirements"));
const ielts = await diffAgainst(db, pub.opportunityId, { ...base, requirements: [{ kind: "ielts_min", value: { overall: 7 } }] });
const rd = ielts.diff.find((x: any) => x.field === "requirements");
check("a changed requirement is caught with before and after", !!rd && rd.before[0].value.overall === 6.5 && rd.after[0].value.overall === 7, JSON.stringify(rd));
const nreq = await diffAgainst(db, pub.opportunityId, { ...base, requirements: [{ kind: "ielts_min", value: { overall: 6.5 } }, { kind: "required_document", value: { document: "cv" } }] });
check("a new requirement is caught", nreq.diff.some((x: any) => x.field === "requirements" && x.after[0].kind === "required_document"));
const dur = await diffAgainst(db, pub.opportunityId, { ...base, program: { ...base.program, durationMonths: 99 } });
check("a changed duration is caught", dur.diff.some((x: any) => x.field === "duration"));
await db.query(`update program_details set language_of_instruction = 'English' where opportunity_id = $1`, [pub.opportunityId]);
const lang = await diffAgainst(db, pub.opportunityId, { ...base, program: { ...base.program, language: "German" } });
check("a changed language of instruction is caught", lang.diff.some((x: any) => x.field === "language"));

pages["https://school.example.edu/masters/ds"] = pageHtml("Fourth edit.");
reply = rec({ requirements: [{ kind: "ielts_min", value: { overall: 7 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] });
check("a page with a new requirement is flagged as changed", await checkPage(db, id, { llm, get, now: day(45) }) === "changed");
const rch = (await openChanges(db, admin)).find((c: any) => c.diff.some((x: any) => x.field === "requirements"));
check("the open change lists the requirement", !!rch);
const rid = (await q(`select id from requirements where opportunity_id = $1 and kind = 'ielts_min'`, [pub.opportunityId]))[0].id;
check("the changed requirement goes back to needs verification", (await q(`select status from current_verification where entity_type = 'requirement' and entity_id = $1 and field_name = 'value'`, [rid]))[0].status === "needs_verification");

pages["https://school.example.edu/masters/ds"] = 404;
check("a missing page is reported", await checkPage(db, id, { llm, get, now: day(60) }) === "failed");
const gone = await openChanges(db, admin);
check("a missing page on a live listing becomes a change", gone.some((c: any) => c.diff[0].field === "page"));
check("the page is marked failing and the source broken", (await q(`select status from watch_pages where id = $1`, [id]))[0].status === "failing" && (await q(`select status from sources where url = 'https://school.example.edu/masters/ds'`))[0].status === "broken");

const idx = (await addPages(db, admin, [{ url: "https://school.example.edu/programmes/", kind: "index", school: "Example University", countryIso2: "DE", pathFilter: "/masters/" }]))[0].id!;
const callsBefore = calls;
pages["https://school.example.edu/programmes/"] = `<a href="/masters/ai">AI</a><a href="/masters/ds">DS</a><a href="/about">About</a><a href="/masters/brochure.pdf">pdf</a><a href="https://other.edu/masters/x">x</a>`;
check("an index page finds programme pages", await checkPage(db, idx, { llm, get, now: T0 }) === "discovered");
const kids = await q(`select url, school, country_iso2, kind from watch_pages where url like '%/masters/%'`);
check("only same-site pages under the filter are added", kids.map((k: any) => k.url).sort().join() === "https://school.example.edu/masters/ai,https://school.example.edu/masters/ds", JSON.stringify(kids));
check("found pages inherit school and country", kids.every((k: any) => k.school === "Example University" && k.country_iso2 === "DE" && k.kind === "programme"));
check("reading an index costs no AI calls", calls === callsBefore);

const np = (await addPages(db, admin, [{ url: "https://school.example.edu/masters/law" }]))[0].id!;
pages["https://school.example.edu/masters/law"] = "<p>Latest news from campus</p>";
reply = JSON.stringify({ relevant: false });
check("a page that is not a programme is paused", await checkPage(db, np, { llm, get, now: T0 }) === "skipped" && (await q(`select status from watch_pages where id = $1`, [np]))[0].status === "paused");

const rb = (await addPages(db, admin, [{ url: "https://closed.example.edu/p" }]))[0].id!;
const robotsGet = async () => { throw new FetchError("ROBOTS", "closed.example.edu asks bots not to read this page"); };
check("a robots refusal blocks the page", await checkPage(db, rb, { llm, get: robotsGet, now: T0 }) === "failed" && (await q(`select status from watch_pages where id = $1`, [rb]))[0].status === "blocked");

const bad1 = (await addPages(db, admin, [{ url: "https://flaky.example.edu/p" }]))[0].id!;
for (let i = 0; i < 4; i++) await checkPage(db, bad1, { llm, get, now: day(i) });
check("repeated network failures mark a page failing", (await q(`select status, fail_count from watch_pages where id = $1`, [bad1]))[0].status === "failing");

const lie = (await addPages(db, admin, [{ url: "https://school.example.edu/masters/fake", school: "Example University", countryIso2: "DE" }]))[0].id!;
pages["https://school.example.edu/masters/fake"] = `<p>MSc Fake. Apply by 1 June 2027.</p><p>${FILLER}</p>`;
reply = rec({ program: { durationMonths: 12, tuitionAmount: 7777, tuitionCurrency: "EUR", tuitionPeriod: "year" } });
await checkPage(db, lie, { llm, get, now: T0 });
const lied = (await q(`select extraction_confidence c, raw_payload from ingestion_staging where source_url = 'https://school.example.edu/masters/fake'`))[0];
check("a fee not on the page lowers confidence and is noted", Number(lied.c) === 0.65 && lied.raw_payload.warnings.length === 1, JSON.stringify(lied));

await db.query(`update watch_pages set last_checked_at = null where status = 'active'`);
const queued = await queueDue(db, day(60), 100);
check("due pages are queued once", queued > 0 && await queueDue(db, day(60), 100) === 0);
check("paused, blocked and failing pages are left alone", (await q(`select count(*)::int c from jobs where type = 'check_page' and (payload->>'pageId')::int in ($1,$2,$3)`, [np, rb, bad1]))[0].c === 0);

let noLlm = "";
try { await checkPage(db, (await addPages(db, admin, [{ url: "https://school.example.edu/masters/x1" }]))[0].id!, { llm: null, get: async (u: string) => ({ url: u, type: "text/html", body: "<p>hello</p>" }), now: T0 }); } catch (e: any) { noLlm = e.message; }
check("reading programme pages needs the AI key", /GEMINI_API_KEY/.test(noLlm));

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
