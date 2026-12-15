import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { track, metrics, NAMES } from "../src/events.js";
import { register } from "../src/auth/service.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const count = async (u: string, n: string) => (await q(`select count(*)::int c from events where user_id=$1 and name=$2`, [u, n]))[0].c;

const adm = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adm]);
const st = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Ev", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Ev Uni", countryIso2: "DE" }, source: { url: "https://ev.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, st.id, adm); await activate(db, pub.opportunityId, adm);
const oid = pub.opportunityId;

const srv = createApiServer(db);
await new Promise<void>(r => srv.listen(0, r));
const port = (srv.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};

const uid = (await call("POST", "/auth/register", { email: "u@x.com", password: "correct-horse-1", consent: true })).body.userId;
check("signup tracked", await count(uid, "signup") === 1);
token = (await call("POST", "/auth/login", { email: "u@x.com", password: "correct-horse-1" })).body.token;

await q(`update jobs set status='done'`);
const dash0 = await call("GET", "/dashboard");
await call("PUT", "/profile/personal", { city: "Calabar" });
await call("PUT", "/profile/step", { step: 1 });
await call("PUT", "/profile/step", { step: 2 });
const dash1 = await call("GET", "/dashboard");
check("dashboard says matches are updating while a recompute is pending", dash0.body.updating === false && dash1.body.updating === true);
check("each step tracked", await count(uid, "profile_step_completed") === 2);

await track(db, uid, "x", {}, true); await track(db, uid, "x", {}, true);
check("once events are recorded once", await count(uid, "x") === 1);
await track(db, "", "x");
check("empty user is ignored", (await q(`select count(*)::int c from events where name='x'`))[0].c === 1);

await call("GET", `/opportunities/${oid}`);
await call("GET", `/opportunities/${oid}`);
check("first decision viewed is once", await count(uid, "first_decision_viewed") === 1);

await call("POST", `/saved/${oid}`);
check("save tracked", await count(uid, "saved") === 1);
const app = await call("POST", `/applications/${oid}`);
check("application start tracked", app.status === 201 && await count(uid, "application_started") === 1);
await call("PATCH", `/applications/${app.body.applicationId}`, { status: "applied" });
check("submit tracked", await count(uid, "application_submitted") === 1);
await call("PATCH", `/applications/${app.body.applicationId}`, { status: "accepted" });
check("outcome tracked", await count(uid, "outcome_reported") === 1);
await call("POST", `/opportunities/${oid}/report`, { kind: "expired", message: "gone" });
check("report tracked", await count(uid, "report_submitted") === 1);

await q(`insert into events (user_id, name, at) values ($1,'first_useful_opportunity', now() + interval '2 hours')`, [uid]);
const m = await metrics(db, 30);
check("funnel counts users", m.funnel.signup.users === 1 && m.funnel.saved.users === 1);
check("funnel lists every event name", NAMES.every(n => n in m.funnel));
check("median hours to first useful", m.signupToFirstUseful.users === 1 && (m.signupToFirstUseful.medianHours ?? 0) >= 2);

check("metrics route needs admin", (await call("GET", "/admin/metrics")).status === 403);
token = (await call("POST", "/auth/login", { email: "adm@x.com", password: "correct-horse-9" })).body.token;
const am = await call("GET", "/admin/metrics?days=7");
check("admin gets metrics", am.status === 200 && am.body.days === 7 && am.body.funnel.signup.users === 1);
srv.close();

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
