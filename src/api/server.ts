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
import { requestReset, resetPassword } from "../auth/reset.js";
import { RecordingSender, type Sender } from "../notify/sender.js";
import { track } from "../events.js";
import { aiRoutes } from "./ai-routes.js";
import { AiError, type Llm } from "../ai/types.js";
import { fileRoutes } from "./file-routes.js";
import { searchRoutes } from "./search-routes.js";
import { adminRoutes } from "./admin-routes.js";
import { sourceRoutes } from "./source-routes.js";
import { visaRoutes } from "./visa-routes.js";
import { betaPublic, betaAuthed } from "./beta-routes.js";
import { limiter, clientIp } from "./limit.js";
import { BetaError } from "../beta/errors.js";
import { inviteInfo, claimInvite, spots } from "../beta/waitlist.js";
import { TERMS_VERSION } from "../beta/terms.js";
import { StorageError, type Store } from "../storage/s3.js";

const publicRoutes: Route[] = [
  ...extraPublicRoutes,
  route("GET", "/health", async (db) => { try { await db.query("select 1"); return ok(200, { status: "ok" }); } catch { return ok(503, { status: "database unavailable" }); } }),
  route("POST", "/auth/login", async (db, _u, req) => {
    const b = await body(req);
    const r = await login(db, b.email, b.password, new Date(), req.headers["user-agent"] as string | undefined);
    return ok(200, { token: r.token, userId: r.userId, role: r.role, expiresAt: r.expiresAt });
  }),
];

const mkRoutes = (docs: boolean): Route[] => [
  ...extraRoutes(docs),
  route("POST", "/auth/logout", async (db, _u, req) => { const t = bearerToken(req); if (t) await logout(db, t); return ok(200, { loggedOut: true }); }),
  route("POST", "/auth/change-password", async (db, u, req) => { const b = await body(req); await changePassword(db, u, b.currentPassword, b.newPassword); return ok(200, { changed: true }); }),
  route("GET", "/profile/completeness", async (db, u) => ok(200, await profileCompleteness(db, u, { documents: docs }))),
  route("GET", "/dashboard", async (db, u, _r, _p, q) => {
    const wanted = Math.max(1, Math.floor(Number(q.get("limit") ?? 20)) || 20);
    const cap = (await usage(db, u, "recommendations")).limit;
    const rows = await dashboardFor(db, u, cap == null ? wanted : Math.min(wanted, cap));
    const updating = (await db.query(`select 1 from jobs where queue='decision' and type='recompute_user' and status in ('queued','running') and payload->>'userId'=$1 limit 1`, [u])).rows.length > 0;
    return ok(200, { results: rows, limited: cap != null, weeklyLimit: cap, updating });
  }),
  route("GET", "/opportunities/:id/readiness", async (db, u, _r, p) => ok(200, await projectedReadiness(db, u, asInt(p.id)))),
  route("GET", "/opportunities/:id/pathways", async (db, u, _r, p) => ok(200, { routes: await findPathways(db, u, asInt(p.id)) })),
  route("GET", "/saved", async (db, u) => ok(200, { saved: await listSaved(db, u) })),
  route("POST", "/saved/:id", async (db, u, _r, p) => { await saveOpportunity(db, u, asInt(p.id)); await track(db, u, "saved", { id: asInt(p.id) }); return ok(201, { saved: true }); }),
  route("DELETE", "/saved/:id", async (db, u, _r, p) => { await unsaveOpportunity(db, u, asInt(p.id)); return ok(200, { saved: false }); }),
  route("GET", "/applications", async (db, u) => ok(200, { applications: await listApplications(db, u) })),
  route("POST", "/applications/:opportunityId", async (db, u, _r, p) => { const applicationId = await startApplication(db, u, asInt(p.opportunityId)); await track(db, u, "application_started", { id: asInt(p.opportunityId) }); return ok(201, { applicationId }); }),
  route("PATCH", "/applications/:id", async (db, u, req, p) => { const b = await body(req); await setApplicationStatus(db, u, asInt(p.id), b.status, b.notes); if (b.status === "applied") await track(db, u, "application_submitted"); if (b.status === "accepted" || b.status === "rejected") await track(db, u, "outcome_reported", { status: b.status }); return ok(200, { updated: true }); }),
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
  : e instanceof BetaError ? (e.code === "INVITE_REQUIRED" || e.code === "FORBIDDEN" ? 403 : e.code === "NOT_FOUND" ? 404 : e.code === "RATE_LIMITED" ? 429 : e.code === "NOT_CONFIGURED" ? 503 : 400)
  : e instanceof StorageError ? (e.code === "NOT_CONFIGURED" ? 503 : 502)
  : e instanceof AiError ? (e.code === "NOT_CONFIGURED" ? 503 : e.code === "PROVIDER_ERROR" ? 502 : 400)
  : e instanceof BillingError ? (e.code === "BAD_SIGNATURE" ? 401 : e.code === "PROVIDER_ERROR" ? 502 : e.code === "PROVIDER_NOT_CONFIGURED" ? 503 : e.code === "NOT_FOUND" ? 404 : 400)
  : e instanceof ProfileError && e.code === "NOT_FOUND" ? 404
  : e instanceof AppsError && e.code === "NOT_FOUND" ? 404
  : e instanceof AppsError && e.code === "LIMIT_REACHED" ? 402
  : e instanceof AppsError || e instanceof ProfileError ? 400 : 500;
const bearerToken = (req: IncomingMessage): string | null => { const h = req.headers.authorization; return h?.startsWith("Bearer ") ? h.slice(7) : null; };

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS ?? "").split(",").map(s => s.trim()).filter(Boolean);

export interface Deps { mail?: Sender; llm?: Llm | null; store?: Store | null; inviteOnly?: boolean; emailReady?: boolean; noLimit?: boolean }

export function createApiServer(db: Db, deps: Deps = {}) {
  const mail = deps.mail ?? new RecordingSender();
  const bd = {
    mail, store: deps.store ?? null, noLimit: !!deps.noLimit,
    features: () => ({ ai: !!deps.llm, uploads: !!deps.store, billing: !!process.env.PAYSTACK_SECRET_KEY, email: !!deps.emailReady, inviteOnly: !!deps.inviteOnly, whatsapp: false, google: false, termsVersion: TERMS_VERSION }),
  };
  const routes = mkRoutes(!!deps.store);
  const authed: Route[] = [...routes, ...searchRoutes, ...adminRoutes, ...sourceRoutes, ...visaRoutes, ...aiRoutes(deps.llm ?? null), ...fileRoutes(deps.store ?? null), ...betaAuthed(bd)];
  const reg = limiter(30, 3600e3), forgot = limiter(10, 3600e3);
  const pub: Route[] = [
    ...publicRoutes,
    ...betaPublic(bd),
    route("POST", "/auth/register", async (d, _u, req) => {
      if (!deps.noLimit && !reg(clientIp(req))) throw new BetaError("RATE_LIMITED", "Too many attempts. Try again later.");
      const b = await body(req);
      if (b.consent !== true) throw new AuthError("CONSENT_REQUIRED", "Please accept the Terms and Privacy Notice to continue");
      const token = typeof b.invite === "string" && b.invite ? b.invite : null;
      if (!token && deps.inviteOnly) throw new BetaError("INVITE_REQUIRED", "ScholarPath is invite-only right now. Join the waitlist and we'll email you an invite.");
      if (!token && (await spots(d)).left <= 0) throw new BetaError("BETA_FULL", "The beta is full right now. Join the waitlist and we'll email you when more places open.");
      if (token) {
        const info = await inviteInfo(d, token);
        if (info.email.toLowerCase() !== String(b.email ?? "").trim().toLowerCase()) throw new BetaError("INVITE_EMAIL", "This invite was sent to a different email address");
      }
      const r = await register(d, b.email, b.password);
      await d.query(`insert into consents (user_id, type, granted, version) values ($1,'terms',true,$2)`, [r.userId, TERMS_VERSION]);
      if (token) await claimInvite(d, token, r.userId);
      await track(d, r.userId, "signup");
      return ok(201, r);
    }),
    route("POST", "/auth/forgot", async (d, _u, req) => { if (!deps.noLimit && !forgot(clientIp(req))) throw new BetaError("RATE_LIMITED", "Too many attempts. Try again later."); await requestReset(d, (await body(req)).email, mail); return ok(200, { sent: true }); }),
    route("POST", "/auth/reset", async (d, _u, req) => { const b = await body(req); await resetPassword(d, b.token, b.password); return ok(200, { reset: true }); }),
  ];
  return createServer(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://internal");
    res.setHeader("content-type", "application/json");
    res.setHeader("x-content-type-options", "nosniff");
    res.setHeader("cache-control", "no-store");
    res.setHeader("referrer-policy", "no-referrer");
    const origin = req.headers.origin;
    if (origin && ALLOWED_ORIGINS.includes(origin)) {
      res.setHeader("access-control-allow-origin", origin);
      res.setHeader("access-control-allow-headers", "content-type, authorization");
      res.setHeader("access-control-allow-methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
    }
    if (req.method === "OPTIONS") { res.writeHead(204); res.end(); return; }
    const respond = async (r: Route, userId: string, params: Record<string, string>) => {
      try {
        const { status, body: respBody } = await r.handler(db, userId, req, params, url.searchParams);
        res.writeHead(status); res.end(JSON.stringify(respBody));
      } catch (e: any) {
        if (e instanceof AppsError && e.code === "LIMIT_REACHED") await track(db, userId, "paywall_shown");
        res.writeHead(errorStatus(e)); res.end(JSON.stringify({ error: e?.message ?? "Internal error", code: e?.code }));
      }
    };
    for (const r of pub) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.pattern);
      if (!m) continue;
      await respond(r, "", Object.fromEntries(r.keys.map((k, i) => [k, m[i + 1]])));
      return;
    }
    for (const r of authed) {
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
