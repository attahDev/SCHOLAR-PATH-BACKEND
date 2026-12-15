import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register } from "../src/auth/service.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { searchAlerts, newMatchAlerts } from "../src/notify/triggers.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const adm = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adm]);
let n = 0;
const mk = async (title: string, iso: string, type = "program") => {
  n++;
  const st = await stageRecord(db, { origin: "manual", extracted: {
    type, title, degreeLevel: "master", fieldSlug: "data-science",
    university: { name: `U${n}`, countryIso2: iso }, source: { url: `https://s${n}.example.edu/x`, type: "university" },
    ...(type === "program" ? { program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" } } : {}),
    requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
  const p = await publishStaged(db, st.id, adm); await activate(db, p.opportunityId, adm);
  return p.opportunityId as number;
};
const decide = (u: string, o: number, e: string) => q(`insert into decision_results (user_id, opportunity_id, profile_version, config_version, eligibility, eligibility_detail, fit, evidence, rank_key) values ($1,$2,1,1,$3,'[]','{}','[]',0) on conflict (user_id, opportunity_id) do update set eligibility=$3`, [u, o, e]);

const u1 = (await register(db, "a@x.com", "correct-horse-1")).userId;
const u2 = (await register(db, "b@x.com", "correct-horse-1")).userId;
const before = await mk("Old Data Science MSc", "DE");

const srv = createApiServer(db);
await new Promise<void>(r => srv.listen(0, r));
const port = (srv.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const login = async (e: string) => (await call("POST", "/auth/login", { email: e, password: "correct-horse-1" })).body.token;
token = await login("a@x.com");

check("empty filters rejected", (await call("POST", "/searches", { name: "x", filters: {} })).status === 400);
check("unknown filter keys are dropped", (await call("POST", "/searches", { name: "x", filters: { evil: "1" } })).status === 400);
check("name required", (await call("POST", "/searches", { name: " ", filters: { q: "data" } })).status === 400);
const s1 = await call("POST", "/searches", { name: "Data in Germany", filters: { q: "data", country: "DE", junk: "x" } });
check("search saved", s1.status === 201);
const list = (await call("GET", "/searches")).body.searches;
check("list shows it with clean filters", list.length === 1 && JSON.stringify(list[0].filters) === JSON.stringify({ q: "data", country: "DE" }) && list[0].alerts === true);

await call("POST", "/searches", { name: "Two", filters: { type: "scholarship" } });
await call("POST", "/searches", { name: "Three", filters: { level: "phd" } });
const over = await call("POST", "/searches", { name: "Four", filters: { level: "master" } });
check("free plan stops at 3", over.status === 402 && over.body.code === "LIMIT_REACHED");
const sid = s1.body.id;
check("deleting frees a slot", (await call("DELETE", `/searches/${(await call("GET", "/searches")).body.searches.find((s: any) => s.name === "Three").id}`)).status === 200 && (await call("POST", "/searches", { name: "Four", filters: { level: "master" } })).status === 201);

token = await login("b@x.com");
check("another user cannot toggle mine", (await call("PATCH", `/searches/${sid}`, { alerts: false })).status === 404);
check("another user cannot delete mine", (await call("DELETE", `/searches/${sid}`)).status === 404);
check("another user sees none of mine", (await call("GET", "/searches")).body.searches.length === 0);
token = await login("a@x.com");

await decide(u1, before, "Eligible");
check("opportunity from before the search never alerts", (await searchAlerts(db, u1)) === 0);

const hit = await mk("New Data Analytics MSc", "DE");
const wrongCountry = await mk("New Data Science MSc", "NL");
const noEligible = await mk("Another Data MSc", "DE");
const unknown = await mk("Unknown Data MSc", "DE");
await decide(u1, hit, "Eligible"); await decide(u1, wrongCountry, "Eligible"); await decide(u1, noEligible, "Not Eligible"); await decide(u1, unknown, "Unknown");
const queued = await searchAlerts(db, u1);
const rows = await q(`select entity_id, payload from notifications where user_id=$1 and entity_type='search' order by id`, [u1]);
const all = [...new Set(rows.map(r => r.entity_id))];
const ids = all.filter(x => x.startsWith(`${sid}:`));
check("only matching, not-ruled-out new opportunities alert", ids.sort().join() === [`${sid}:${hit}`, `${sid}:${unknown}`].sort().join(), ids.join());
check("alert names the search", rows.find(r => r.entity_id.startsWith(`${sid}:`)).payload.subject.includes("Data in Germany"));
check("queued count is one per opportunity and search", queued === all.length, `${queued} vs ${all.length}`);
const again = await searchAlerts(db, u1);
check("running again alerts nothing new", again === 0);

await newMatchAlerts(db, u1).catch(() => {});
await q(`insert into notifications (user_id, channel, type, entity_type, entity_id, day_bucket, payload) values ($1,'in_app','new_match','opportunity',$2,'once','{}')`, [u1, "999"]);
const dup = await mk("Dup Data MSc", "DE");
await decide(u1, dup, "Eligible");
await q(`insert into notifications (user_id, channel, type, entity_type, entity_id, day_bucket, payload) values ($1,'in_app','new_match','opportunity',$2,'once','{}')`, [u1, String(dup)]);
await searchAlerts(db, u1);
check("no second alert when the profile alert already went out", (await q(`select count(*)::int c from notifications where user_id=$1 and entity_type='search' and entity_id=$2`, [u1, `${sid}:${dup}`]))[0].c === 0);

await call("PATCH", `/searches/${sid}`, { alerts: false });
const later = await mk("Later Data MSc", "DE");
await decide(u1, later, "Eligible");
await searchAlerts(db, u1);
check("alerts off means silence", (await q(`select count(*)::int c from notifications where user_id=$1 and entity_type='search' and entity_id=$2`, [u1, `${sid}:${later}`]))[0].c === 0);
await call("PATCH", `/searches/${sid}`, { alerts: true });
await searchAlerts(db, u1);
check("alerts back on picks it up", (await q(`select count(*)::int c from notifications where user_id=$1 and entity_type='search' and entity_id=$2`, [u1, `${sid}:${later}`]))[0].c > 0);

check("other user got nothing", (await q(`select count(*)::int c from notifications where user_id=$1`, [u2]))[0].c === 0);
srv.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
