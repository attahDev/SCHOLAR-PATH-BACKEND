import { route, ok, asInt, body, type Route } from "./routing.js";
import type { Sender } from "../notify/sender.js";
import type { Store } from "../storage/s3.js";
import { limiter, clientIp } from "./limit.js";
import { betaOn } from "../entitlements.js";
import { BetaError } from "../beta/errors.js";
import { joinWaitlist, listWaitlist, inviteBatch, removeEntry, inviteInfo, spots } from "../beta/waitlist.js";
import { sendFeedback, listFeedback, setFeedbackStatus } from "../beta/feedback.js";
import { exportData, deleteAccount } from "../beta/account.js";

export interface BetaDeps { mail: Sender; store: Store | null; noLimit: boolean; features: () => Record<string, unknown> }

export const betaPublic = (d: BetaDeps): Route[] => {
  const wl = limiter(5, 3600e3);
  return [
    route("GET", "/features", async (db) => ok(200, { ...d.features(), beta: await betaOn(db), spots: await spots(db) })),
    route("POST", "/waitlist", async (db, _u, req) => {
      if (!d.noLimit && !wl(clientIp(req))) throw new BetaError("RATE_LIMITED", "Too many sign-ups from this connection. Try again later.");
      await joinWaitlist(db, d.mail, await body(req));
      return ok(200, { joined: true });
    }),
    route("GET", "/invite/:token", async (db, _u, _r, p) => ok(200, await inviteInfo(db, p.token))),
  ];
};

export const betaAuthed = (d: BetaDeps): Route[] => [
  route("POST", "/feedback", async (db, u, req) => ok(201, { id: await sendFeedback(db, u, await body(req)) })),
  route("GET", "/me/export", async (db, u) => ok(200, await exportData(db, u))),
  route("DELETE", "/me", async (db, u, req) => { await deleteAccount(db, d.store, u, (await body(req)).password); return ok(200, { deleted: true }); }),
  route("GET", "/admin/waitlist", async (db, u, _r, _p, q) => ok(200, await listWaitlist(db, u, q.get("status") ?? undefined))),
  route("POST", "/admin/waitlist/invite", async (db, u, req) => ok(200, await inviteBatch(db, d.mail, u, await body(req)))),
  route("POST", "/admin/waitlist/:id/remove", async (db, u, _r, p) => { await removeEntry(db, u, asInt(p.id)); return ok(200, { removed: true }); }),
  route("GET", "/admin/feedback", async (db, u, _r, _p, q) => ok(200, { feedback: await listFeedback(db, u, q.get("status") ?? undefined) })),
  route("PATCH", "/admin/feedback/:id", async (db, u, req, p) => { await setFeedbackStatus(db, u, asInt(p.id), (await body(req)).status); return ok(200, { updated: true }); }),
];
