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
import { usage } from "../entitlements.js";
import { route, ok, asInt, body, type Route } from "./routing.js";
import { extraRoutes, extraPublicRoutes } from "./extra-routes.js";
import { CatalogError } from "../catalog/common.js";
import { BillingError } from "../billing/paystack.js";
import { canViewApplication } from "../apps/tracker.js";
import { register, login, logout, changePassword, sessionUser, AuthError } from "../auth/service.js";

/**
 * Real bearer-token auth: POST /auth/login returns an opaque token; every other route requires
 * `Authorization: Bearer <token>`, verified against the sessions table (see src/auth/service.ts).
 * `/health`, `/auth/register` and `/auth/login` are the only routes that don't require a session.
 */
const publicRoutes: Route[] = [
  ...extraPublicRoutes,
  route("GET", "/health", async () => ok(200, { status: "ok" })),
  route("POST", "/auth/register", async (db, _u, req) => { const b = await body(req); return ok(201, await register(db, b.email, b.password)); }),
  route("POST", "/auth/login", async (db, _u, req) => {
    const b = await body(req);
    const r = await login(db, b.email, b.password, new Date(), req.headers["user-agent"] as string | undefined);
    return ok(200, { token: r.token, userId: r.userId, role: r.role, expiresAt: r.expiresAt });
  }),
];

const routes: Route[] = [
  ...extraRoutes,
  route("POST", "/auth/logout", async (db, _u, req) => { const t = bearerToken(req); if (t) await logout(db, t); return ok(200, { loggedOut: true }); }),
  route("POST", "/auth/change-password", async (db, u, req) => { const b = await body(req); await changePassword(db, u, b.currentPassword, b.newPassword); return ok(200, { changed: true }); }),
  route("GET", "/profile/completeness", async (db, u) => ok(200, await profileCompleteness(db, u))),
  route("GET", "/dashboard", async (db, u, _r, _p, q) => {
    const wanted = Math.min(Number(q.get("limit") ?? 20) || 20, 100);
    const cap = (await usage(db, u, "recommendations")).limit;   // null = unlimited (Premium, or beta)
    const rows = await dashboardFor(db, u, cap == null ? wanted : Math.min(wanted, cap));
    return ok(200, { results: rows, limited: cap != null, weeklyLimit: cap });
  }),
  route("GET", "/opportunities/:id/readiness", async (db, u, _r, p) => ok(200, await projectedReadiness(db, u, asInt(p.id)))),
  route("GET", "/opportunities/:id/pathways", async (db, u, _r, p) => ok(200, { routes: await findPathways(db, u, asInt(p.id)) })),
  route("GET", "/saved", async (db, u) => ok(200, { saved: await listSaved(db, u) })),
  route("POST", "/saved/:id", async (db, u, _r, p) => { await saveOpportunity(db, u, asInt(p.id)); return ok(201, { saved: true }); }),
  route("DELETE", "/saved/:id", async (db, u, _r, p) => { await unsaveOpportunity(db, u, asInt(p.id)); return ok(200, { saved: false }); }),
  route("GET", "/applications", async (db, u) => ok(200, { applications: await listApplications(db, u) })),
  route("POST", "/applications/:opportunityId", async (db, u, _r, p) => ok(201, { applicationId: await startApplication(db, u, asInt(p.opportunityId)) })),
  route("PATCH", "/applications/:id", async (db, u, req, p) => { const b = await body(req); await setApplicationStatus(db, u, asInt(p.id), b.status, b.notes); return ok(200, { updated: true }); }),
  route("POST", "/applications/:id/refresh", async (db, u, _r, p) => { await canViewApplication(db, u, asInt(p.id)); await refreshChecklist(db, asInt(p.id)); return ok(200, { refreshed: true }); }),
  route("GET", "/applications/:id/readiness", async (db, u, _r, p) => { await canViewApplication(db, u, asInt(p.id)); return ok(200, await readinessForApplication(db, asInt(p.id))); }),
  route("GET", "/notifications", async (db, u) => ok(200, { notifications: await (async () => (await db.query(`select id, channel, type, payload, status, created_at, sent_at, read_at from notifications where user_id=$1 order by created_at desc limit 50`, [u])).rows)() })),
  route("POST", "/notifications/:id/read", async (db, u, _r, p) => { await markRead(db, u, asInt(p.id)); return ok(200, { read: true }); }),
  route("PUT", "/notification-prefs/:channel/:type", async (db, u, req, p) => { const b = await body(req); await setPreference(db, u, p.channel, p.type, !!b.enabled); return ok(200, { updated: true }); }),
  route("GET", "/compare", async (db, u, _r, _p, q) => ok(200, await compareOpportunities(db, u, (q.get("ids") ?? "").split(",").filter(Boolean).map(asInt)))),
];

const errorStatus = (e: unknown) =>
  e instanceof AuthError && e.code === "EMAIL_TAKEN" ? 409
  : e instanceof AuthError && (e.code === "INVALID_CREDENTIALS" || e.code === "LOCKED_OUT") ? 401
  : e instanceof AuthError ? 400
  : e instanceof CatalogError ? (e.code === "FORBIDDEN" ? 403 : e.code === "NOT_FOUND" ? 404 : e.code === "RATE_LIMITED" ? 429 : 400)
  : e instanceof BillingError ? (e.code === "BAD_SIGNATURE" ? 401 : e.code === "PROVIDER_ERROR" ? 502 : e.code === "PROVIDER_NOT_CONFIGURED" ? 503 : e.code === "NOT_FOUND" ? 404 : 400)
  : e instanceof ProfileError && e.code === "NOT_FOUND" ? 404
  : e instanceof AppsError && e.code === "NOT_FOUND" ? 404
  : e instanceof AppsError && e.code === "LIMIT_REACHED" ? 402
  : e instanceof AppsError || e instanceof ProfileError ? 400 : 500;
const bearerToken = (req: IncomingMessage): string | null => { const h = req.headers.authorization; return h?.startsWith("Bearer ") ? h.slice(7) : null; };

/** Comma-separated origins allowed to call this API from a browser (e.g. your Vercel deployment(s)).
 *  Unset in dev = same-origin/non-browser tools only. Render: set ALLOWED_ORIGINS in the service's env vars. */
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "").split(",").map(s => s.trim()).filter(Boolean);

export function createApiServer(db: Db) {
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://internal");
    res.setHeader("content-type", "application/json");
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-headers", "content-type, authorization");
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }   // CORS preflight
    const respond = async (r: Route, userId: string, params: Record<string, string>) => {
      try {
        const { status, body: respBody } = await r.handler(db, userId, req, params, url.searchParams);
        res.writeHead(status); res.end(JSON.stringify(respBody));
      } catch (e: any) {
        res.writeHead(errorStatus(e)); res.end(JSON.stringify({ error: e?.message ?? "Internal error", code: e?.code }));
      }
    };
    for (const r of publicRoutes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      await respond(r, "", Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]])));
      return;
    }
    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      const token = bearerToken(req);
      const session = token ? await sessionUser(db, token) : null;
      if (!session) { res.writeHead(401); res.end(JSON.stringify({ error: "Missing or invalid bearer token" })); return; }
      await respond(r, session.userId, Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]])));
      return;
    }
    res.writeHead(404); res.end(JSON.stringify({ error: "Not found" }));
  });
}
