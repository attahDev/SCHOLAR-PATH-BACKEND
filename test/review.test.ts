import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register } from "../src/auth/service.js";
import { stageRecord, publishStaged } from "../src/catalog/staging.js";
import { flagConflict } from "../src/catalog/verification.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const adm = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adm]);
await register(db, "stu@x.com", "correct-horse-1");
const st = await stageRecord(db, { origin: "manual", extracted: {
  type: "program", title: "MSc Review Test", degreeLevel: "master", fieldSlug: "data-science",
  university: { name: "Rev Uni", countryIso2: "DE" }, source: { url: "https://rev.example.edu/msc", type: "university" },
  program: { durationMonths: 24, tuitionAmount: 2000, tuitionCurrency: "EUR", tuitionPeriod: "year" },
  requirements: [{ kind: "min_gpa", operator: ">=", value: { value: 2.0, scale: 4 }, originalText: "GPA of at least 2.0" }], deadlines: [{ type: "admission", closesOn: "2027-06-01" }] } });
const oid = (await publishStaged(db, st.id, adm)).opportunityId as number;

const srv = createApiServer(db);
await new Promise<void>(r => srv.listen(0, r));
const port = (srv.address() as any).port;
let token = "";
const call = async (method: string, path: string, body?: unknown) => {
  const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null) };
};
const login = async (e: string, p: string) => (await call("POST", "/auth/login", { email: e, password: p })).body.token;

token = await login("stu@x.com", "correct-horse-1");
check("student cannot list", (await call("GET", "/admin/opportunities")).status === 403);
check("student cannot review", (await call("GET", `/admin/opportunities/${oid}/review`)).status === 403);
check("student cannot verify", (await call("POST", "/admin/verify", { entityType: "opportunity", entityId: oid, fieldName: "tuition", status: "verified" })).status === 403);

token = await login("adm@x.com", "correct-horse-9");
const list = await call("GET", "/admin/opportunities?status=draft");
check("admin lists drafts", list.status === 200 && list.body.opportunities.some((o: any) => o.id === oid));
check("filter by verification works", (await call("GET", "/admin/opportunities?verification=verified")).body.opportunities.length === 0);

const v0 = (await call("GET", `/admin/opportunities/${oid}/review`)).body;
check("review lists tuition, requirement and deadline", v0.fields.length === 3 && ["tuition", "value", "closes_on"].every(f => v0.fields.some((x: any) => x.field === f)));
check("everything starts unverified", v0.fields.every((f: any) => f.status === "needs_verification"));
check("values are readable", v0.fields.find((f: any) => f.field === "tuition").value === "2000 EUR per year" && v0.fields.find((f: any) => f.field === "closes_on").value === "2027-06-01");
check("requirement value is readable, not raw json", v0.fields.find((f: any) => f.field === "value").value === ">= 2 / 4");
check("original text is shown", v0.fields.find((f: any) => f.field === "value").note === "GPA of at least 2.0");
check("source is listed", v0.sources.length === 1 && v0.sources[0].url === "https://rev.example.edu/msc" && v0.opportunity.source_url === "https://rev.example.edu/msc");

const verify = (f: any, status = "verified", extra: any = {}) => call("POST", "/admin/verify", { entityType: f.entityType, entityId: f.entityId, fieldName: f.field, status, sourceId: v0.opportunity.source_id, ...extra });
check("bad status rejected", (await verify(v0.fields[0], "great")).status === 400);
check("bad entity type rejected", (await call("POST", "/admin/verify", { entityType: "user", entityId: 1, fieldName: "x", status: "verified" })).status === 400);
check("fractional id rejected", (await call("POST", "/admin/verify", { entityType: "opportunity", entityId: 1.5, fieldName: "x", status: "verified" })).status === 400);
check("unknown source rejected", (await verify(v0.fields[0], "verified", { sourceId: 99999 })).status === 404);
check("unknown opportunity is 404", (await call("GET", "/admin/opportunities/99999/review")).status === 404);

const r1 = await verify(v0.fields[0], "verified", { note: "checked the page" });
check("verifying one field keeps the rest open", r1.status === 200 && r1.body.status === "needs_verification");
const v1 = (await call("GET", `/admin/opportunities/${oid}/review`)).body;
const f0 = v1.fields.find((f: any) => f.field === v0.fields[0].field && f.entityType === v0.fields[0].entityType);
check("review shows the new status and note", f0.status === "verified" && f0.checkNote === "checked the page" && f0.checkedAt != null);

await verify(v0.fields[1]);
const r3 = await verify(v0.fields[2]);
check("all verified makes the opportunity verified", r3.body.status === "verified" && (await q(`select verification_status from opportunities where id=$1`, [oid]))[0].verification_status === "verified");
check("list reflects it", (await call("GET", "/admin/opportunities?verification=verified")).body.opportunities.some((o: any) => o.id === oid));

const dl = v0.fields.find((f: any) => f.entityType === "deadline");
const cid = await flagConflict(db, { adminId: adm, entityType: "deadline", entityId: dl.entityId, fieldName: "closes_on", valueA: "2027-06-01", valueB: "2027-05-15", sourceA: v0.opportunity.source_id });
const v2 = (await call("GET", `/admin/opportunities/${oid}/review`)).body;
check("conflict shows up open", v2.conflicts.length === 1 && v2.conflicts[0].id === cid && v2.fields.find((f: any) => f.entityType === "deadline").status === "conflicting");
check("opportunity turns conflicting", v2.opportunity.verification_status === "conflicting");
check("resolve needs a source", (await call("POST", `/admin/conflicts/${cid}/resolve`, { resolvedValue: "2027-05-15" })).status === 400);
const res = await call("POST", `/admin/conflicts/${cid}/resolve`, { resolvedValue: "2027-05-15", sourceId: v0.opportunity.source_id });
check("resolving settles it", res.status === 200 && res.body.status === "verified");
const v3 = (await call("GET", `/admin/opportunities/${oid}/review`)).body;
check("conflict list is empty again", v3.conflicts.length === 0 && v3.opportunity.verification_status === "verified");
check("resolving twice is 404", (await call("POST", `/admin/conflicts/${cid}/resolve`, { resolvedValue: "x", sourceId: v0.opportunity.source_id })).status === 404);

srv.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
