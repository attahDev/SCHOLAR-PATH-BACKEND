import { PGlite } from "@electric-sql/pglite";
import { fileURLToPath } from "node:url";
import { migrate } from "../src/migrate.js";
import { register, login, logout, logoutAll, sessionUser, changePassword, AuthError } from "../src/auth/service.js";
import { hashPassword, verifyPassword, passwordErrors } from "../src/auth/password.js";
import { newToken, hashToken } from "../src/auth/tokens.js";

let failures = 0, total = 0;
const check = (name: string, ok: boolean, detail = "") => { total++; if (!ok) failures++; console.log((ok ? "pass " : "FAIL ") + name + (ok ? "" : "  " + detail)); };
const throws = async (fn: () => unknown, code?: string) => Promise.resolve().then(fn).then(() => false, (e: any) => code ? e.code === code : true);
const db = new PGlite() as any;
await migrate(db, fileURLToPath(new URL("../db/migrations", import.meta.url)));
const q = async (sql: string, p: any[] = []) => (await db.query(sql, p)).rows as any[];

// --- Password hashing ---
const h = await hashPassword("correct-horse-1");
check("hash is not the plaintext password", h !== "correct-horse-1");
check("correct password verifies", await verifyPassword("correct-horse-1", h));
check("wrong password does not verify", !(await verifyPassword("wrong-password-1", h)));
check("two hashes of the same password differ (random salt)", (await hashPassword("correct-horse-1")) !== h);
check("weak password (too short) rejected", passwordErrors("abc123").length > 0);
check("password with no digits rejected", passwordErrors("abcdefgh").length > 0);
check("a reasonable password passes", passwordErrors("correct-horse-1").length === 0);

// --- Tokens ---
const t1 = newToken(), t2 = newToken();
check("tokens are unique", t1.token !== t2.token);
check("hashing is deterministic (needed to look sessions up by hash)", hashToken(t1.token) === t1.hash);
check("the raw token cannot be recovered from its hash", hashToken(t1.token) !== t1.token);

// --- Registration ---
const reg = await register(db, "ada@example.com", "correct-horse-1");
check("registration creates a user with the password provider", (await q(`select auth_provider, password_hash from users where id=$1`, [reg.userId]))[0].auth_provider === "password");
check("the stored hash is never the raw password", (await q(`select password_hash from users where id=$1`, [reg.userId]))[0].password_hash !== "correct-horse-1");
check("invalid email rejected", await throws(() => register(db, "not-an-email", "correct-horse-1"), "INVALID"));
check("weak password rejected at registration", await throws(() => register(db, "weak@example.com", "abc"), "WEAK_PASSWORD"));
check("duplicate email rejected", await throws(() => register(db, "ADA@example.com", "correct-horse-1"), "EMAIL_TAKEN"));

// --- Login ---
const session = await login(db, "ada@example.com", "correct-horse-1");
check("login returns a usable token", typeof session.token === "string" && session.token.length > 20);
check("login records the user's id and role", session.userId === reg.userId && session.role === "student");
check("session is verifiable right after login", (await sessionUser(db, session.token))?.userId === reg.userId);
check("wrong password fails with a generic error", await throws(() => login(db, "ada@example.com", "wrong-password-1"), "INVALID_CREDENTIALS"));
check("nonexistent email fails with the SAME generic error (no account enumeration)", await throws(() => login(db, "nobody@example.com", "correct-horse-1"), "INVALID_CREDENTIALS"));
check("a bogus token does not resolve to a session", await sessionUser(db, "not-a-real-token") === null);

// --- Lockout ---
// One failed attempt already happened above ("wrong password fails"), so 3 more keeps us at 4 (< 5).
for (let i = 0; i < 3; i++) await login(db, "ada@example.com", "wrong-password-1").catch(() => {});
check("still locked-out-free just under the threshold", await login(db, "ada@example.com", "correct-horse-1").then(() => true, () => false));
for (let i = 0; i < 5; i++) await login(db, "ada@example.com", "wrong-password-1").catch(() => {});
check("too many failed attempts locks out even the CORRECT password", await throws(() => login(db, "ada@example.com", "correct-horse-1"), "LOCKED_OUT"));

// --- Logout & expiry ---
const s2 = await login(db, "ada@example.com", "correct-horse-1", new Date(Date.now() + 20 * 60 * 1000)); // outside the lockout window
check("logout revokes the session", await (async () => { await logout(db, s2.token); return (await sessionUser(db, s2.token)) === null; })());
const expired = await login(db, "ada@example.com", "correct-horse-1", new Date(Date.now() + 40 * 60 * 1000));
check("an expired session is rejected", await sessionUser(db, expired.token, new Date(Date.now() + 40 * 60 * 1000 + 31 * 24 * 60 * 60 * 1000)) === null);

const bob = await register(db, "bob@example.com", "correct-horse-2");
const bobS1 = await login(db, "bob@example.com", "correct-horse-2", new Date());
const bobS2 = await login(db, "bob@example.com", "correct-horse-2", new Date());
const revoked = await logoutAll(db, bob.userId);
check("logoutAll revokes every active session for the user", revoked === 2 && (await sessionUser(db, bobS1.token)) === null && (await sessionUser(db, bobS2.token)) === null);

// --- Change password ---
const carol = await register(db, "carol@example.com", "correct-horse-3");
const carolS = await login(db, "carol@example.com", "correct-horse-3", new Date());
check("wrong current password rejected", await throws(() => changePassword(db, carol.userId, "wrong", "new-password-1"), "INVALID_CREDENTIALS"));
await changePassword(db, carol.userId, "correct-horse-3", "new-password-1");
check("new password works after change", await login(db, "carol@example.com", "new-password-1").then(() => true, () => false));
check("changing password logs out other sessions", (await sessionUser(db, carolS.token)) === null);

console.log(`\n${total - failures}/${total} passed`);
process.exit(failures ? 1 : 0);
