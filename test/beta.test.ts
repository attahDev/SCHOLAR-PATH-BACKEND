import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register } from "../src/auth/service.js";
import { RecordingSender } from "../src/notify/sender.js";
import { uploadDocument } from "../src/profile/documents.js";
import { addEducation } from "../src/profile/education.js";
import type { Store } from "../src/storage/s3.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

const gone: string[] = [];
const store: Store = { putUrl: () => "x", getUrl: () => "x", head: async () => null, remove: async k => { gone.push(k); } };
const mail = new RecordingSender();
process.env.APP_URL = "https://app.example.com";

const mk = (deps: any) => createApiServer(db, { mail, store, emailReady: true, ...deps });
const open = mk({ inviteOnly: false, noLimit: true });
const closed = mk({ inviteOnly: true, noLimit: true });
const limited = mk({ inviteOnly: true });
const bare = createApiServer(db, { mail, noLimit: true });
const servers = [open, closed, limited, bare];
for (const s of servers) await new Promise<void>(r => s.listen(0, r));
const port = (s: any) => s.address().port;
let token = "";
const call = async (srv: any, method: string, path: string, body?: unknown, headers: Record<string, string> = {}) => {
  const r = await fetch(`http://127.0.0.1:${port(srv)}${path}`, { method, headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}), ...headers }, body: body === undefined ? undefined : JSON.stringify(body) });
  return { status: r.status, body: await r.json().catch(() => null), headers: r.headers };
};
const login = async (srv: any, e: string, p: string) => (await call(srv, "POST", "/auth/login", { email: e, password: p })).body.token;

const adm = (await register(db, "adm@x.com", "correct-horse-9")).userId;
await q(`update users set role='admin' where id=$1`, [adm]);

const f1 = await call(closed, "GET", "/features");
check("features report what is switched on", f1.status === 200 && f1.body.inviteOnly === true && f1.body.uploads === true && f1.body.ai === false && f1.body.billing === false && f1.body.whatsapp === false && f1.body.email === true);
check("features say whether the beta plan is on", f1.body.beta === false);
check("features are public", f1.status === 200);
check("responses carry security headers", f1.headers.get("x-content-type-options") === "nosniff" && f1.headers.get("cache-control") === "no-store");
check("health checks the database", (await call(open, "GET", "/health")).body.status === "ok");

await q(`update app_flags set value='true' where key='beta_premium_free'`);
check("the beta flag shows up in features", (await call(open, "GET", "/features")).body.beta === true);
await q(`update app_flags set value='false' where key='beta_premium_free'`);

const stu = (await register(db, "comp@x.com", "correct-horse-1")).userId;
token = await login(open, "comp@x.com", "correct-horse-1");
const withDocs = await call(open, "GET", "/profile/completeness");
const noDocs = await call(bare, "GET", "/profile/completeness");
check("document upload counts towards completeness when it is on", withDocs.body.missing.some((m: any) => m.key === "documents_core"));
check("nothing asks for documents when upload is off", !noDocs.body.missing.some((m: any) => m.key === "documents_core") && noDocs.body.percent >= withDocs.body.percent);
check("the same holds on the account endpoint", (await call(bare, "GET", "/me")).body.completeness.missing.every((m: any) => m.key !== "documents_core"));
token = "";

const j = (e: string, extra: any = {}) => ({ email: e, name: "Ada", country: "ng", interest: "Data science", consent: true, ...extra });
check("joining the waitlist works", (await call(closed, "POST", "/waitlist", j("Ada@Example.com"))).status === 200);
check("a confirmation email goes out", mail.sent.length === 1 && mail.sent[0].to === "ada@example.com");
await call(closed, "POST", "/waitlist", j("ada@example.com"));
check("joining twice sends nothing more and says nothing", mail.sent.length === 1 && (await q(`select count(*)::int c from waitlist`))[0].c === 1);
check("country is normalised", (await q(`select country_iso2 from waitlist`))[0].country_iso2 === "NG");
check("bad email rejected", (await call(closed, "POST", "/waitlist", j("nope"))).status === 400);
check("consent required", (await call(closed, "POST", "/waitlist", j("c@x.com", { consent: false }))).status === 400);
await call(closed, "POST", "/waitlist", j("d@x.com", { country: "ZZ", name: "x".repeat(500) }));
const d = (await q(`select country_iso2, length(name) l from waitlist where email='d@x.com'`))[0];
check("unknown country dropped and long text trimmed", d.country_iso2 === null && d.l === 100);

let hit = 0;
for (let i = 0; i < 7; i++) hit = (await call(limited, "POST", "/waitlist", j(`rl${i}@x.com`), { "x-forwarded-for": "9.9.9.9" })).status;
check("the sixth sign-up from one address is limited", hit === 429);
check("another address is not limited", (await call(limited, "POST", "/waitlist", j("rl9@x.com"), { "x-forwarded-for": "8.8.8.8" })).status === 200);

const reg = (srv: any, body: any) => call(srv, "POST", "/auth/register", { password: "correct-horse-1", consent: true, ...body });
check("invite-only blocks sign-up without an invite", (await reg(closed, { email: "walkin@x.com" })).status === 403);
check("consent is required to register", (await reg(open, { email: "nc@x.com", consent: false })).status === 400);
check("a made-up invite is rejected", (await reg(closed, { email: "ada@example.com", invite: "bogus" })).status === 400);

check("only admins see the waitlist", (await call(closed, "GET", "/admin/waitlist")).status === 401);
await register(db, "stu@x.com", "correct-horse-1");
token = await login(closed, "stu@x.com", "correct-horse-1");
check("a student cannot see the waitlist", (await call(closed, "GET", "/admin/waitlist")).status === 403);
check("a student cannot send invites", (await call(closed, "POST", "/admin/waitlist/invite", { count: 5 })).status === 403);

token = await login(closed, "adm@x.com", "correct-horse-9");
const wl = await call(closed, "GET", "/admin/waitlist");
check("admin sees entries and counts", wl.status === 200 && wl.body.counts.waiting >= 2 && wl.body.entries[0].email === "ada@example.com");
delete process.env.APP_URL;
check("invites refuse to go out without APP_URL", (await call(closed, "POST", "/admin/waitlist/invite", { count: 1 })).status === 503);
process.env.APP_URL = "https://app.example.com";
mail.sent.length = 0;
const inv = await call(closed, "POST", "/admin/waitlist/invite", { count: 1 });
check("the oldest waiting person is invited first", inv.body.invited === 1 && mail.sent[0].to === "ada@example.com");
const link = mail.sent[0].body.match(/register\?invite=([\w-]+)/);
check("the invite email links to the site with a token", !!link && mail.sent[0].body.includes("https://app.example.com/register?invite="));
const tok = link![1];
check("the token is stored hashed", (await q(`select invite_token_hash h from waitlist where email='ada@example.com'`))[0].h !== tok);

token = "";
check("the invite page can show who it is for", (await call(closed, "GET", `/invite/${tok}`)).body.email === "ada@example.com");
check("an invite only works for its own email", (await reg(closed, { email: "other@x.com", invite: tok })).status === 400);
const ok1 = await reg(closed, { email: "ADA@example.com", invite: tok });
check("the invited person can register", ok1.status === 201);
const c = (await q(`select type, granted, version from consents where user_id=$1`, [ok1.body.userId]))[0];
check("consent is recorded with the terms version", c.type === "terms" && c.granted === true && c.version === "2026-12-10");
check("the waitlist entry is marked joined", (await q(`select status, joined_user_id from waitlist where email='ada@example.com'`))[0].status === "joined");
check("an invite cannot be used twice", (await reg(closed, { email: "ada2@example.com", invite: tok })).status === 400 && (await call(closed, "GET", `/invite/${tok}`)).status === 400);

token = await login(closed, "adm@x.com", "correct-horse-9");
await call(closed, "POST", "/admin/waitlist/invite", { count: 1 });
const dTok = mail.sent[mail.sent.length - 1].body.match(/invite=([\w-]+)/)![1];
await q(`update waitlist set invite_expires_at = now() - interval '1 day' where email='d@x.com'`);
token = "";
check("an expired invite is refused", (await reg(closed, { email: "d@x.com", invite: dTok })).status === 400);
token = await login(closed, "adm@x.com", "correct-horse-9");
const ids = (await q(`select id from waitlist where email like 'rl%' order by id limit 2`)).map(r => r.id);
const picked = await call(closed, "POST", "/admin/waitlist/invite", { ids });
check("admin can invite chosen people", picked.body.invited === 2);
check("admin can remove an entry", (await call(closed, "POST", `/admin/waitlist/${ids[0]}/remove`)).status === 200 && (await q(`select status from waitlist where id=$1`, [ids[0]]))[0].status === "removed");
check("removing a missing entry is 404", (await call(closed, "POST", "/admin/waitlist/99999/remove")).status === 404);

token = "";
const ok2 = await reg(open, { email: "walkin@x.com" });
check("open mode lets anyone register with consent", ok2.status === 201);

token = await login(open, "walkin@x.com", "correct-horse-1");
check("feedback needs a real message", (await call(open, "POST", "/feedback", { message: "a" })).status === 400);
const fb = await call(open, "POST", "/feedback", { kind: "idea", message: "Add Canada scholarships", page: "/search" });
check("feedback is saved", fb.status === 201 && (await q(`select kind, page from feedback`))[0].kind === "idea");
check("an unknown kind becomes other", (await call(open, "POST", "/feedback", { kind: "weird", message: "hello there" })).status === 201 && (await q(`select kind from feedback order by id desc limit 1`))[0].kind === "other");
check("a student cannot read feedback", (await call(open, "GET", "/admin/feedback")).status === 403);
await q(`insert into feedback (user_id, kind, message) select $1,'other','x' from generate_series(1,25)`, [ok2.body.userId]);
check("feedback is capped per day", (await call(open, "POST", "/feedback", { message: "one more please" })).status === 429);
token = await login(open, "adm@x.com", "correct-horse-9");
const fl = await call(open, "GET", "/admin/feedback?status=new");
check("admin reads feedback with the sender", fl.status === 200 && fl.body.feedback.some((x: any) => x.email === "walkin@x.com" && x.message === "Add Canada scholarships"));
check("admin can mark feedback seen", (await call(open, "PATCH", `/admin/feedback/${fb.body.id}`, { status: "seen" })).status === 200 && (await q(`select status from feedback where id=$1`, [fb.body.id]))[0].status === "seen");
check("an unknown feedback status is rejected", (await call(open, "PATCH", `/admin/feedback/${fb.body.id}`, { status: "lost" })).status === 400);

const uid = ok2.body.userId;
const edu = await addEducation(db, uid, { institutionName: "Uni", institutionCountryIso2: "NG", degreeLevel: "bachelor" as any, fieldSlug: "computer-science", status: "enrolled" as any });
await uploadDocument(db, uid, "cv", `docs/${uid}/cv/a.pdf`);
await q(`insert into saved_searches (user_id, name, filters) values ($1,'mine','{"q":"data"}')`, [uid]);
token = await login(open, "walkin@x.com", "correct-horse-1");
const ex = await call(open, "GET", "/me/export");
check("export has the account", ex.status === 200 && ex.body.user.email === "walkin@x.com");
check("export covers profile, education, documents, searches and feedback", ["education_records", "documents", "saved_searches", "feedback", "consents"].every(t => (ex.body.data[t] ?? []).length > 0), Object.keys(ex.body.data).join());
check("export never includes secrets", !JSON.stringify(ex.body).match(/password_hash|token_hash/) && !ex.body.data.sessions && !ex.body.data.password_resets);
check("export includes only this person", JSON.stringify(ex.body).indexOf("ada@example.com") === -1);

check("deleting with the wrong password is refused and keeps the session", (await call(open, "DELETE", "/me", { password: "nope" })).status === 400 && (await call(open, "GET", "/me/export")).status === 200);
check("an admin cannot delete themselves here", await (async () => { const t = token; token = await login(open, "adm@x.com", "correct-horse-9"); const r = await call(open, "DELETE", "/me", { password: "correct-horse-9" }); token = t; return r.status === 403; })());
await q(`insert into waitlist (email, status) values ('walkin@x.com','joined')`);
const del = await call(open, "DELETE", "/me", { password: "correct-horse-1" });
check("deleting with the right password works", del.status === 200);
check("the account is gone", (await q(`select count(*)::int c from users where id=$1`, [uid]))[0].c === 0);
const tables = (await q(`select table_name t from information_schema.columns where table_schema='public' and column_name='user_id'`)).map(r => r.t);
let left = 0;
for (const t of tables) left += (await q(`select count(*)::int c from "${t}" where user_id=$1`, [uid]))[0].c;
check("nothing tied to the account is left in any table", left === 0, String(left));
check("their uploaded file is removed from storage", gone.includes(`docs/${uid}/cv/a.pdf`));
check("their waitlist entry and login history are gone", (await q(`select count(*)::int c from waitlist where lower(email)='walkin@x.com'`))[0].c === 0 && (await q(`select count(*)::int c from login_attempts where lower(email)='walkin@x.com'`))[0].c === 0);
check("their session no longer works", (await call(open, "GET", "/me/export")).status === 401);
check("other accounts are untouched", (await q(`select count(*)::int c from users where lower(email) in ('stu@x.com','ada@example.com','adm@x.com')`))[0].c === 3);

for (const s of servers) s.close();
console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
