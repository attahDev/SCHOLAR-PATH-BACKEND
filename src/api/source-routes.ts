import { route, ok, asInt, body, type Route } from "./routing.js";
import { CatalogError } from "../catalog/common.js";
import { requestRegisterImport } from "../sources/registers/run.js";
import { supply, setPaused } from "../sources/supply.js";
import { addPages, listPages, queuePage, openChanges, resolveChange, coverage, crawlerStatus } from "../sources/watch.js";

export const sourceRoutes: Route[] = [
  route("POST", "/admin/watch", async (db, u, req) => {
    const b = await body(req);
    if (!Array.isArray(b.pages) || !b.pages.length) throw new CatalogError("INVALID", "Send a list of pages to watch");
    return ok(201, { results: await addPages(db, u, b.pages) });
  }),
  route("GET", "/admin/crawler", async (db, u) => ok(200, await crawlerStatus(db, u))),
  route("POST", "/admin/registers/:source/run", async (db, u, _r, p) => { await requestRegisterImport(db, u, p.source).catch(e => { throw e instanceof CatalogError ? e : new CatalogError("INVALID", e.message); }); return ok(202, { started: true }); }),
  route("GET", "/admin/supply", async (db, u) => ok(200, await supply(db, u))),
  route("POST", "/admin/supply", async (db, u, req) => { const b = await body(req); await setPaused(db, u, String(b.source), String(b.iso), !!b.paused); return ok(200, { saved: true }); }),
  route("GET", "/admin/coverage", async (db, u) => ok(200, await coverage(db, u))),
  route("GET", "/admin/watch", async (db, u) => ok(200, await listPages(db, u))),
  route("POST", "/admin/watch/:id/check", async (db, u, _r, p) => { await queuePage(db, u, asInt(p.id)); return ok(202, { queued: true }); }),
  route("GET", "/admin/changes", async (db, u) => ok(200, { changes: await openChanges(db, u) })),
  route("POST", "/admin/changes/:id/resolve", async (db, u, req, p) => {
    const b = await body(req);
    if (b.status !== "dismissed" && b.status !== "done") throw new CatalogError("INVALID", "status must be dismissed or done");
    await resolveChange(db, u, asInt(p.id), b.status, b.note);
    return ok(200, { resolved: true });
  }),
];
