import { route, ok, asInt, body, type Route } from "./routing.js";
import { listOpps, reviewView } from "../catalog/review.js";
import { resolveConflict } from "../catalog/verification.js";
import { CatalogError } from "../catalog/common.js";
import { listUsers, setRole } from "../auth/admins.js";
import { dataOverview, listSchools, schoolBrief, listingBrief } from "../admin/data.js";
import { addPolicyPage, reapplyPolicy } from "../catalog/school-policy.js";

export const adminRoutes: Route[] = [
  route("GET", "/admin/users", async (db, u, _r, _p, q) => ok(200, await listUsers(db, u, q.get("q") ?? ""))),
  route("POST", "/admin/users/:id/role", async (db, u, req, p) => ok(200, await setRole(db, u, p.id, String((await body(req)).role ?? "")))),
  route("GET", "/admin/data/overview", async (db, u) => ok(200, await dataOverview(db, u))),
  route("GET", "/admin/schools", async (db, u, _r, _p, q) => ok(200, await listSchools(db, u, { country: q.get("country") ?? undefined, q: q.get("q") ?? undefined, programmes: q.get("programmes") ?? undefined, limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined }))),
  route("POST", "/admin/schools/:id/policy-page", async (db, u, r, p) => { const b = await body(r); if (typeof b.url !== "string") throw new CatalogError("INVALID", "Send the page address"); return ok(202, await addPolicyPage(db, u, asInt(p.id), b.url.trim())); }),
  route("POST", "/admin/schools/:id/policy/apply", async (db, u, _r, p) => ok(200, await reapplyPolicy(db, u, asInt(p.id)))),
  route("GET", "/admin/schools/:id", async (db, u, _r, p) => ok(200, await schoolBrief(db, u, asInt(p.id)))),
  route("GET", "/admin/opportunities/:id/brief", async (db, u, _r, p) => ok(200, await listingBrief(db, u, asInt(p.id)))),
  route("GET", "/admin/opportunities", async (db, u, _r, _p, q) => ok(200, await listOpps(db, u, q.get("status") ?? undefined, q.get("verification") ?? undefined, { country: q.get("country") ?? undefined, q: q.get("q") ?? undefined, level: q.get("level") ?? undefined, source: q.get("source") ?? undefined, gap: q.get("gap") ?? undefined, limit: Number(q.get("limit")) || undefined, offset: Number(q.get("offset")) || undefined }))),
  route("GET", "/admin/opportunities/:id/review", async (db, u, _r, p) => ok(200, await reviewView(db, u, asInt(p.id)))),
  route("POST", "/admin/conflicts/:id/resolve", async (db, u, req, p) => {
    const b = await body(req);
    if (!Number.isInteger(b.sourceId)) throw new CatalogError("INVALID", "Pick the source that settles it");
    return ok(200, { status: await resolveConflict(db, { adminId: u, conflictId: asInt(p.id), resolvedValue: b.resolvedValue, sourceId: b.sourceId }) });
  }),
];
