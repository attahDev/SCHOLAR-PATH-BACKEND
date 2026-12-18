import { route, ok, asInt, type Route } from "./routing.js";
import { visaFor } from "../visa/lookup.js";

const num = (s: string | null) => { const n = Number(s); return s && Number.isFinite(n) ? n : null; };
const iso = (s: string | null) => s && /^[A-Za-z]{2}$/.test(s) ? s.toUpperCase() : null;

export const visaRoutes: Route[] = [
  route("GET", "/opportunities/:id/visa", async (db, _u, _r, p, q) =>
    ok(200, await visaFor(db, asInt(p.id), { age: num(q.get("age")), nationality: iso(q.get("nationality")), degree: iso(q.get("degree")) }))),
];
