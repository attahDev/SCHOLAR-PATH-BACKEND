import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { Db } from "../db.js";
import { dashboardFor } from "../decision/engine.js";
import { findPathways } from "../decision/pathways.js";
import { saveOpportunity, unsaveOpportunity, listSaved } from "../apps/saved.js";
import { startApplication, setApplicationStatus, listApplications, refreshChecklist } from "../apps/tracker.js";
import { readinessForApplication, projectedReadiness } from "../apps/readiness.js";
import { compareOpportunities } from "../apps/compare.js";
import { profileCompleteness } from "../profile/completeness.js";
import { AppsError } from "../apps/common.js";
import { setPreference } from "../notify/preferences.js";
import { markRead } from "../notify/dispatch.js";
import { ProfileError } from "../profile/common.js";

/**
 * Deliberately minimal: no framework, no real auth. `x-user-id` stands in for a verified session
 * until real auth is wired up. Every handler is a thin wrapper around a tested service function --
 * this file has (almost) no business logic of its own, on purpose.
 */
type Handler = (db: Db, userId: string, req: IncomingMessage, params: Record<string, string>, query: URLSearchParams) => Promise<{ status: number; body: unknown }>;
interface Route { method: string; pattern: RegExp; keys: string[]; handler: Handler }

function route(method: string, path: string, handler: Handler): Route {
  const keys: string[] = [];
  const pattern = new RegExp("^" + path.replace(/:([a-zA-Z]+)/g, (_, k) => { keys.push(k); return "([^/]+)"; }) + "$");
  return { method, pattern, keys, handler };
}

const ok = (status: number, body: unknown) => ({ status, body });
const asInt = (s: string) => { const n = Number(s); if (!Number.isInteger(n)) throw new AppsError("INVALID", `Expected an integer, got "${s}"`); return n; };

const routes: Route[] = [
  route("GET", "/health", async () => ok(200, { status: "ok" })),
  route("GET", "/profile/completeness", async (db, u) => ok(200, await profileCompleteness(db, u))),
  route("GET", "/dashboard", async (db, u, _r, _p, q) => ok(200, { results: await dashboardFor(db, u, Number(q.get("limit") ?? 20)) })),
  route("GET", "/opportunities/:id/readiness", async (db, u, _r, p) => ok(200, await projectedReadiness(db, u, asInt(p.id)))),
  route("GET", "/opportunities/:id/pathways", async (db, u, _r, p) => ok(200, { routes: await findPathways(db, u, asInt(p.id)) })),
  route("GET", "/saved", async (db, u) => ok(200, { saved: await listSaved(db, u) })),
  route("POST", "/saved/:id", async (db, u, _r, p) => { await saveOpportunity(db, u, asInt(p.id)); return ok(201, { saved: true }); }),
  route("DELETE", "/saved/:id", async (db, u, _r, p) => { await unsaveOpportunity(db, u, asInt(p.id)); return ok(200, { saved: false }); }),
  route("GET", "/applications", async (db, u) => ok(200, { applications: await listApplications(db, u) })),
  route("POST", "/applications/:opportunityId", async (db, u, _r, p) => ok(201, { applicationId: await startApplication(db, u, asInt(p.opportunityId)) })),
  route("PATCH", "/applications/:id", async (db, u, req, p) => { const b = await body(req); await setApplicationStatus(db, u, asInt(p.id), b.status, b.notes); return ok(200, { updated: true }); }),
  route("POST", "/applications/:id/refresh", async (db, u, _r, p) => { await refreshChecklist(db, asInt(p.id)); return ok(200, { refreshed: true }); }),
  route("GET", "/applications/:id/readiness", async (db, u, _r, p) => ok(200, await readinessForApplication(db, asInt(p.id)))),
  route("GET", "/notifications", async (db, u) => ok(200, { notifications: await (async () => (await db.query(`select id, channel, type, payload, status, created_at, sent_at, read_at from notifications where user_id=$1 order by created_at desc limit 50`, [u])).rows)() })),
  route("POST", "/notifications/:id/read", async (db, u, _r, p) => { await markRead(db, u, asInt(p.id)); return ok(200, { read: true }); }),
  route("PUT", "/notification-prefs/:channel/:type", async (db, u, req, p) => { const b = await body(req); await setPreference(db, u, p.channel, p.type, !!b.enabled); return ok(200, { updated: true }); }),
  route("GET", "/compare", async (db, u, _r, _p, q) => ok(200, await compareOpportunities(db, u, (q.get("ids") ?? "").split(",").filter(Boolean).map(asInt)))),
];

async function body(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const c of req) chunks.push(c as Buffer);
  if (!chunks.length) return {};
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new AppsError("INVALID", "Malformed JSON body"); }
}

const errorStatus = (e: unknown) => e instanceof AppsError && e.code === "NOT_FOUND" ? 404
  : e instanceof AppsError && e.code === "LIMIT_REACHED" ? 402
  : e instanceof AppsError || e instanceof ProfileError ? 400 : 500;

export function createApiServer(db: Db) {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const userId = req.headers["x-user-id"] as string | undefined;
    const url = new URL(req.url ?? "/", "http://internal");
    res.setHeader("content-type", "application/json");
    if (!userId && url.pathname !== "/health") { res.writeHead(401); res.end(JSON.stringify({ error: "Missing x-user-id header" })); return; }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]]));
      try {
        const { status, body: respBody } = await r.handler(db, userId!, req, params, url.searchParams);
        res.writeHead(status); res.end(JSON.stringify(respBody));
      } catch (e: any) {
        res.writeHead(errorStatus(e)); res.end(JSON.stringify({ error: e?.message ?? "Internal error", code: e?.code }));
      }
      return;
    }
    res.writeHead(404); res.end(JSON.stringify({ error: "Not found" }));
  });
}
