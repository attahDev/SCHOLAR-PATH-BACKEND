import { route, ok, asInt, body, type Route } from "./routing.js";
import { createSearch, listSearches, removeSearch, setSearchAlerts } from "../apps/searches.js";

export const searchRoutes: Route[] = [
  route("GET", "/searches", async (db, u) => ok(200, { searches: await listSearches(db, u) })),
  route("POST", "/searches", async (db, u, req) => { const b = await body(req); return ok(201, { id: await createSearch(db, u, b.name, b.filters) }); }),
  route("PATCH", "/searches/:id", async (db, u, req, p) => { const b = await body(req); await setSearchAlerts(db, u, asInt(p.id), b.alerts); return ok(200, { updated: true }); }),
  route("DELETE", "/searches/:id", async (db, u, _r, p) => { await removeSearch(db, u, asInt(p.id)); return ok(200, { removed: true }); }),
];
