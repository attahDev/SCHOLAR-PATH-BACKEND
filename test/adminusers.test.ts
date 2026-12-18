// Checks that only admins can list accounts and change roles, and that coverage lists every country.
import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { register } from "../src/auth/service.js";
import { listUsers, setRole } from "../src/auth/admins.js";
import { coverage, crawlerStatus } from "../src/sources/watch.js";
import { systemId } from "../src/sources/auto.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];
const fails = async (fn: () => Promise<unknown>) => { try { await fn(); return ""; } catch (e: any) { return e.code ?? e.message; } };

const boss = (await register(db, "boss@example.com", "a-long-password-1")).userId;
const kid = (await register(db, "kid@example.com", "a-long-password-1")).userId;
await db.query(`update users set role = 'admin' where id = $1`, [boss]);
const sys = await systemId(db);

check("a student cannot list accounts", await fails(() => listUsers(db, kid)) === "FORBIDDEN");
check("a student cannot change roles", await fails(() => setRole(db, kid, kid, "admin")) === "FORBIDDEN");
const all = (await listUsers(db, boss)).users;
check("admins list real accounts and hide the system account", all.length === 2 && all[0].email === "boss@example.com" && !all.some((u: any) => u.email.includes("internal")));
check("the list can be searched by email", (await listUsers(db, boss, "KID")).users.length === 1);
const r = await setRole(db, boss, kid, "admin");
check("an admin can make someone an admin", r.role === "admin" && (await q(`select role from users where id = $1`, [kid]))[0].role === "admin");
check("the change is recorded", (await q(`select count(*)::int c from audit_log where entity = 'user_role'`))[0].c === 1);
check("an admin cannot remove their own role", await fails(() => setRole(db, boss, boss, "student")) === "INVALID");
await setRole(db, boss, kid, "student");
check("an admin can be demoted by another admin", (await q(`select role from users where id = $1`, [kid]))[0].role === "student");
check("only admin and student are valid roles", await fails(() => setRole(db, boss, kid, "owner")) === "INVALID");
check("an unknown user is not found", await fails(() => setRole(db, boss, "00000000-0000-0000-0000-000000000000", "admin")) === "NOT_FOUND");
check("the system account cannot be changed", await fails(() => setRole(db, boss, sys, "student")) === "NOT_FOUND");

await db.query(`insert into watch_pages (url, kind, school, country_iso2) values ('https://a.example.fr/', 'index', 'A', 'FR'), ('https://a.example.fr/p', 'programme', 'A', 'FR')`);
check("coverage is admin only", await fails(() => coverage(db, kid)) === "FORBIDDEN");
const cov = (await coverage(db, boss)).countries;
check("coverage lists every country with the emptiest first", cov.length > 190 && cov[0].schools === 0 && cov.find((c: any) => c.iso2 === "FR")?.schools === 1 && cov.find((c: any) => c.iso2 === "FR")?.pages === 1);

check("crawler status is admin only", await fails(() => crawlerStatus(db, kid)) === "FORBIDDEN");
const st = await crawlerStatus(db, boss);
check("crawler status reports pages, jobs and the last round", st.pages.some((p: any) => p.kind === "index" && p.total === 1) && Array.isArray(st.jobs) && st.lastRound === null && st.liveListings === 0 && typeof st.geminiConfigured === "boolean");

console.log(`\n${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
