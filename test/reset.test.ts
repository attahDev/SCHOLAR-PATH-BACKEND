import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { createApiServer } from "../src/api/server.js";
import { register, login, sessionUser } from "../src/auth/service.js";
import { requestReset, resetPassword } from "../src/auth/reset.js";
import { RecordingSender } from "../src/notify/sender.js";

let bad = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) bad++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const fails = async (fn: () => unknown, code: string) => Promise.resolve().then(fn).then(() => false, (e: any) => e.code === code);
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const mail = new RecordingSender();
const tok = () => mail.sent[mail.sent.length - 1].body.match(/token=([\w-]+)/)![1];

const { userId } = await register(db, "a@x.com", "correct-horse-1");
const old = await login(db, "a@x.com", "correct-horse-1");

await requestReset(db, "nobody@x.com", mail);
check("unknown email sends nothing", mail.sent.length === 0);
await requestReset(db, "bad", mail);
check("malformed email sends nothing", mail.sent.length === 0);

await requestReset(db, "a@x.com", mail);
check("known email gets one message", mail.sent.length === 1 && mail.sent[0].to === "a@x.com");
check("message carries a token link", /\/reset\?token=[\w-]+/.test(mail.sent[0].body));
const stored = (await db.query(`select token_hash from password_resets`)).rows[0].token_hash;
check("only a hash of the token is stored", stored !== tok() && stored.length === 64);

check("garbage token rejected", await fails(() => resetPassword(db, "nope", "new-pass-word-2"), "INVALID_TOKEN"));
check("weak password rejected", await fails(() => resetPassword(db, tok(), "abc"), "WEAK_PASSWORD"));
check("weak attempt does not burn the token", (await db.query(`select 1 from password_resets where used_at is null`)).rows.length === 1);

const t = tok();
await resetPassword(db, t, "new-pass-word-2");
check("new password logs in", !!(await login(db, "a@x.com", "new-pass-word-2")).token);
check("old password no longer works", await fails(() => login(db, "a@x.com", "correct-horse-1"), "INVALID_CREDENTIALS"));
check("old session is revoked", (await sessionUser(db, old.token)) === null);
check("token is single use", await fails(() => resetPassword(db, t, "another-pass-3"), "INVALID_TOKEN"));

await requestReset(db, "a@x.com", mail);
const t2 = tok();
check("expired token rejected", await fails(() => resetPassword(db, t2, "later-pass-4", new Date(Date.now() + 2 * 3600 * 1000)), "INVALID_TOKEN"));

for (let i = 0; i < 5; i++) await login(db, "a@x.com", "wrong-pass-9").catch(() => {});
check("locked out after failures", await fails(() => login(db, "a@x.com", "new-pass-word-2"), "LOCKED_OUT"));
await resetPassword(db, t2, "later-pass-4");
check("reset clears the lockout", !!(await login(db, "a@x.com", "later-pass-4")).token);

const m2 = new RecordingSender();
await register(db, "b@x.com", "correct-horse-1");
for (let i = 0; i < 5; i++) await requestReset(db, "b@x.com", m2);
check("reset requests are capped per hour", m2.sent.length === 3);

const srv = createApiServer(db, { mail });
await new Promise<void>(r => srv.listen(0, r));
const port = (srv.address() as any).port;
const call = async (path: string, b: unknown) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
const n = mail.sent.length;
const f1 = await call("/auth/forgot", { email: "ghost@x.com" });
const f2 = await call("/auth/forgot", { email: "a@x.com" });
check("forgot answers the same for known and unknown emails", f1.status === 200 && f2.status === 200 && f1.body.sent === f2.body.sent);
check("only the known email was mailed", mail.sent.length === n + 1);
const r1 = await call("/auth/reset", { token: tok(), password: "http-pass-5" });
check("reset over http", r1.status === 200 && r1.body.reset === true);
const r2 = await call("/auth/reset", { token: "bad", password: "http-pass-5" });
check("bad token over http is 400", r2.status === 400 && r2.body.code === "INVALID_TOKEN");
srv.close();

console.log(`${total - bad}/${total} passed`);
process.exit(bad ? 1 : 0);
