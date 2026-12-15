import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { setPersonal } from "../src/profile/onboarding.js";
import { register, login } from "../src/auth/service.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const user = async (email: string, role = "student") => (await q(`insert into users (email, role) values ($1,$2) returning id`, [email, role]))[0].id as string;

const admin = await user("admin@example.com", "admin");
const { userId: stu } = await register(db, "stu@example.com", "correct-horse-1");
const stuSession = await login(db, "stu@example.com", "correct-horse-1");
await setPersonal(db, stu, { fullName: "Ada", citizenshipCountryId: (await q(`select id from countries where iso2='NG'`))[0].id });
const staged = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc API Test", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "API Test University", countryIso2: "DE" }, source: { url: "https://api-test.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 } }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, staged.id, admin);
await activate(db, pub.opportunityId, admin);

const server = createApiServer(db);
await new Promise<void>(resolve => server.listen(0, resolve));
const port = (server.address() as any).port;
const api = async (method: string, path: string, opts: { token?: string | null; body?: unknown } = {}) => {
  const token = opts.token === undefined ? stuSession.token : opts.token;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, {
    method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
    body: opts.body ? JSON.stringify(opts.body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) };
};

check("health check needs no auth", (await api("GET", "/health", { token: null })).status === 200);
check("missing bearer token is rejected with 401", (await fetch(`http://127.0.0.1:${port}/dashboard`)).status === 401);
check("an invalid bearer token is rejected with 401", (await api("GET", "/dashboard", { token: "not-a-real-token" })).status === 401);
check("unknown route is 404", (await api("GET", "/nope")).status === 404);

const regResp = await api("POST", "/auth/register", { token: null, body: { email: "new-user@example.com", password: "correct-horse-9", consent: true } });
check("POST /auth/register creates an account (public route, no token needed)", regResp.status === 201);
const loginResp = await api("POST", "/auth/login", { token: null, body: { email: "new-user@example.com", password: "correct-horse-9" } });
check("POST /auth/login returns a usable token", loginResp.status === 200 && typeof (loginResp.body as any).token === "string");
const newToken = (loginResp.body as any).token;
check("the new token works on a protected route", (await api("GET", "/profile/completeness", { token: newToken })).status === 200);
const badLogin = await api("POST", "/auth/login", { token: null, body: { email: "new-user@example.com", password: "wrong-password" } });
check("wrong password on /auth/login returns 401, not 500", badLogin.status === 401);
const logoutResp = await api("POST", "/auth/logout", { token: newToken });
check("POST /auth/logout revokes the token", logoutResp.status === 200 && (await api("GET", "/profile/completeness", { token: newToken })).status === 401);

const save = await api("POST", `/saved/${pub.opportunityId}`);
check("POST /saved/:id saves and returns 201", save.status === 201 && (save.body as any).saved === true);
const listed = await api("GET", "/saved");
check("GET /saved reflects the save", (listed.body as any).saved.some((s: any) => s.id === pub.opportunityId));
const unsave = await api("DELETE", `/saved/${pub.opportunityId}`);
check("DELETE /saved/:id unsaves and returns 200", unsave.status === 200 && (unsave.body as any).saved === false);

const start = await api("POST", `/applications/${pub.opportunityId}`);
check("POST /applications/:opportunityId starts tracking", start.status === 201 && typeof (start.body as any).applicationId === "number");
const appId = (start.body as any).applicationId;
const patch = await api("PATCH", `/applications/${appId}`, { body: { status: "preparing" } });
check("PATCH /applications/:id updates status", patch.status === 200);
const badPatch = await api("PATCH", `/applications/${appId}`, { body: { status: "not_a_real_status" } });
check("invalid status returns 400, not 500", badPatch.status === 400);
const readiness = await api("GET", `/applications/${appId}/readiness`);
check("GET /applications/:id/readiness returns a percent", typeof (readiness.body as any).percent === "number");

const dash = await api("GET", "/dashboard");
check("GET /dashboard returns results", Array.isArray((dash.body as any).results));
const completeness = await api("GET", "/profile/completeness");
check("GET /profile/completeness returns a score", typeof (completeness.body as any).percent === "number");

const missingCompare = await api("GET", "/compare?ids=999999,999998");
check("comparing opportunities that don't exist fails cleanly, not with a 500", missingCompare.status >= 400 && missingCompare.status < 500, String(missingCompare.status));

const prefUpdate = await api("PUT", "/notification-prefs/whatsapp/deadline", { body: { enabled: true } });
check("PUT /notification-prefs/:channel/:type updates a preference", prefUpdate.status === 200);
const notifs = await api("GET", "/notifications");
check("GET /notifications returns a list (possibly empty)", Array.isArray((notifs.body as any).notifications));

server.close();
console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
