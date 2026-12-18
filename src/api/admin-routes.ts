import { route, ok, asInt, body, type Route } from "./routing.js";
import { listOpps, reviewView } from "../catalog/review.js";
import { resolveConflict } from "../catalog/verification.js";
import { CatalogError } from "../catalog/common.js";
import { listUsers, setRole } from "../auth/admins.js";

export const adminRoutes: Route[] = [
  route("GET", "/admin/users", async (db, u, _r, _p, q) => ok(200, await listUsers(db, u, q.get("q") ?? ""))),
  route("POST", "/admin/users/:id/role", async (db, u, req, p) => ok(200, await setRole(db, u, p.id, String((await body(req)).role ?? "")))),
  route("GET", "/admin/opportunities", async (db, u, _r, _p, q) => ok(200, { opportunities: await listOpps(db, u, q.get("status") ?? undefined, q.get("verification") ?? undefined) })),
  route("GET", "/admin/opportunities/:id/review", async (db, u, _r, p) => ok(200, await reviewView(db, u, asInt(p.id)))),
  route("POST", "/admin/conflicts/:id/resolve", async (db, u, req, p) => {
    const b = await body(req);
    if (!Number.isInteger(b.sourceId)) throw new CatalogError("INVALID", "Pick the source that settles it");
    return ok(200, { status: await resolveConflict(db, { adminId: u, conflictId: asInt(p.id), resolvedValue: b.resolvedValue, sourceId: b.sourceId }) });
  }),
];
