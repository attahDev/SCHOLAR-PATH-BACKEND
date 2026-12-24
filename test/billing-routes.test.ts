import { PGlite } from "@electric-sql/pglite";
import { createHmac } from "node:crypto";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { activate } from "../src/catalog/lifecycle.js";
import { register, login } from "../src/auth/service.js";
import { currentPlanCode } from "../src/entitlements.js";

process.env.PAYSTACK_SECRET_KEY = "sk_test_secret";
process.env.ALLOWED_ORIGINS = "https://app.example.com";
const { createApiServer } = await import("../src/api/server.js");
let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const adminId = (await register(db, "admin@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adminId]);
const sadm = await login(db, "admin@x.com", "correct-horse-9");
const a = await register(db, "a@x.com", "correct-horse-1"), b = await register(db, "b@x.com", "correct-horse-2");
const sa = await login(db, "a@x.com", "correct-horse-1"), sb = await login(db, "b@x.com", "correct-horse-2");
const staged = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Billing Test", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Billing Uni", countryIso2: "DE" }, source: { url: "https://b.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const pub = await publishStaged(db, staged.id, adminId); await activate(db, pub.opportunityId, adminId);

const server = createApiServer(db);
await new Promise<void>(r => server.listen(0, r));
const port = (server.address() as any).port;
const call = async (method: string, path: string, o: { token?: string | null; body?: unknown; raw?: string; headers?: Record<string, string> } = {}) => {
  const token = o.token === undefined ? sa.token : o.token;
  const res = await fetch(`http://127.0.0.1:${port}${path}`, { method,
    headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...(o.headers ?? {}) },
    body: o.raw ?? (o.body ? JSON.stringify(o.body) : undefined) });
  return { status: res.status, body: await res.json().catch(() => null), headers: res.headers };
};

const pre = await fetch(`http://127.0.0.1:${port}/profile/personal`, { method: "OPTIONS", headers: { origin: "https://app.example.com" } });
check("CORS preflight allows PUT", (pre.headers.get("access-control-allow-methods") ?? "").includes("PUT"));

await q(`insert into user_profiles (user_id) values ($1) on conflict do nothing`, [a.userId]);
const app = await call("POST", `/applications/${pub.opportunityId}`);
const appId = app.body.applicationId;
check("owner can read their application readiness", (await call("GET", `/applications/${appId}/readiness`)).status === 200);
check("another user cannot read it (404)", (await call("GET", `/applications/${appId}/readiness`, { token: sb.token })).status === 404);
check("another user cannot refresh it (404)", (await call("POST", `/applications/${appId}/refresh`, { token: sb.token })).status === 404);

check("PUT /profile/personal works", (await call("PUT", "/profile/personal", { body: { fullName: "Ada" } })).status === 200);
check("GET /profile returns the profile", (await call("GET", "/profile")).body?.profile?.full_name === "Ada");
const edu = await call("POST", "/profile/education", { body: { institutionName: "UNN", institutionCountryIso2: "NG", degreeLevel: "bachelor", fieldSlug: "computer-science" } });
check("POST /profile/education creates a record", edu.status === 201);
check("user B cannot add GPA to A's education record", (await call("POST", `/profile/education/${edu.body.educationId}/gpa`, { token: sb.token, body: { value: 3.2, scale: 5 } })).status === 404);
const upd = await call("PUT", `/profile/education/${edu.body.educationId}`, { body: { institutionName: "UNN Nsukka", institutionCountryIso2: "NG", degreeLevel: "master" } });
check("PUT /profile/education updates in place", upd.status === 200 && (await call("GET", "/profile/education")).body.education.length === 1 && (await call("GET", "/profile/education")).body.education[0].institution_name === "UNN Nsukka");
check("user B cannot update A's education record", (await call("PUT", `/profile/education/${edu.body.educationId}`, { token: sb.token, body: { institutionName: "X", degreeLevel: "bachelor" } })).status === 404);
check("GET /opportunities lists active ones", (await call("GET", "/opportunities?q=Billing")).body.results.length === 1);
const detail = await call("GET", `/opportunities/${pub.opportunityId}`);
check("GET /opportunities/:id returns a decision with eligibility", detail.status === 200 && !!detail.body.decision?.eligibility, JSON.stringify(detail.body).slice(0, 200));
check("non-admin is refused on admin routes (403)", (await call("GET", "/admin/staging")).status === 403);
check("admin can list staging", (await call("GET", "/admin/staging", { token: sadm.token })).status === 200);
await db.query(`insert into ingestion_staging (origin, source_url, raw_payload, extracted, extraction_confidence, validation_errors, external_ref) values ('import', 'https://x.example/1', '{}', '{"title":"Imported"}', 1, '[]', 'test:1'), ('import', 'https://x.example/2', '{}', '{"title":"Broken"}', 1, '["tuitionPeriod is required with tuitionAmount"]', 'test:2')`);
const stg = await call("GET", "/admin/staging", { token: sadm.token });
check("imports waiting to publish stay out of the review list", !stg.body.staged.some((x: any) => x.extracted.title === "Imported") && stg.body.waitingImports === 1, JSON.stringify(stg.body.waitingImports));
check("an import with problems does appear for review", stg.body.staged.some((x: any) => x.extracted.title === "Broken"));
const rep0 = await call("POST", `/opportunities/${pub.opportunityId}/report`, { body: { kind: "expired" } });
const reps = await call("GET", "/admin/reports?status=open", { token: sadm.token });
check("admin sees open reports", reps.status === 200 && reps.body.reports.length >= 1);
check("admin can resolve a report", (await call("PATCH", `/admin/reports/${rep0.body.reportId}`, { token: sadm.token, body: { status: "resolved", note: "fixed" } })).status === 200);

const prefs = await call("GET", "/notification-prefs");
check("GET /notification-prefs returns defaults (WhatsApp off)", prefs.status === 200 && prefs.body.prefs.length === 12 && prefs.body.prefs.filter((p: any) => p.channel === "whatsapp").every((p: any) => !p.enabled));

check("user can report an opportunity", (await call("POST", `/opportunities/${pub.opportunityId}/report`, { body: { kind: "broken_link", message: "404" } })).status === 201);
check("unknown report kind is rejected", (await call("POST", `/opportunities/${pub.opportunityId}/report`, { body: { kind: "nonsense" } })).status === 400);

const dash = await call("GET", "/dashboard");
check("free dashboard reports it is limited", dash.body.limited === true && dash.body.weeklyLimit === 1000);

const ref = await call("GET", "/reference", { token: null });
check("GET /reference is public and lists countries, fields and grading systems", ref.status === 200 && ref.body.countries.length > 10 && ref.body.fields.length > 5 && Array.isArray(ref.body.gradingSystems));
check("GET /plans is public", (await call("GET", "/plans", { token: null })).body.plans.length >= 3);
check("checkout refuses a plan with no price set", (await call("POST", "/billing/checkout", { body: { planCode: "premium_monthly" } })).status === 400);

const sign = (raw: string) => createHmac("sha512", "sk_test_secret").update(raw).digest("hex");
await q(`update plans set price_cents = 500000, currency = 'NGN' where code = 'premium_monthly'`);
const ev = JSON.stringify({ event: "charge.success", data: { metadata: { userId: a.userId, planCode: "premium_monthly" }, customer: { email: "a@x.com", customer_code: "CUS_1" } } });
check("webhook with bad signature is rejected (401)", (await call("POST", "/webhooks/paystack", { token: null, raw: ev, headers: { "x-paystack-signature": "nope" } })).status === 401);
check("a free user is on the free plan before payment", (await currentPlanCode(db, a.userId)) === "free");
const w1 = await call("POST", "/webhooks/paystack", { token: null, raw: ev, headers: { "x-paystack-signature": sign(ev) } });
check("valid charge.success activates Premium", w1.status === 200 && (await currentPlanCode(db, a.userId)) === "premium_monthly", JSON.stringify(w1.body));
const w2 = await call("POST", "/webhooks/paystack", { token: null, raw: ev, headers: { "x-paystack-signature": sign(ev) } });
check("replaying the same event is a no-op (idempotent)", w2.body.duplicate === true && (await q(`select count(*)::int c from subscriptions where user_id=$1`, [a.userId]))[0].c === 1);
const dis = JSON.stringify({ event: "subscription.disable", data: { subscription_code: "SUB_1", customer: { email: "a@x.com" } } });
await call("POST", "/webhooks/paystack", { token: null, raw: dis, headers: { "x-paystack-signature": sign(dis) } });
check("cancelled sub keeps Premium until period end", (await currentPlanCode(db, a.userId)) === "premium_monthly");
await q(`update subscriptions set current_period_end = now() - interval '1 day' where user_id=$1`, [a.userId]);
check("...then falls back to Free", (await currentPlanCode(db, a.userId)) === "free");
const fail = JSON.stringify({ event: "invoice.payment_failed", data: { customer: { email: "a@x.com" } } });
await call("POST", "/webhooks/paystack", { token: null, raw: fail, headers: { "x-paystack-signature": sign(fail) } });
check("payment failure marks the subscription past_due", (await q(`select status from subscriptions where user_id=$1`, [a.userId]))[0].status === "past_due");

server.close();
console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
