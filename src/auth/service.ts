import type { Db } from "../db.js";
import { hashPassword, verifyPassword, passwordErrors } from "./password.js";
import { newToken, hashToken, SESSION_TTL_MS } from "./tokens.js";

export class AuthError extends Error { constructor(public code: string, message: string) { super(message); } }

const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const WINDOW_MS = 15 * 60 * 1000, MAX_ATTEMPTS = 5;   // 5 failed attempts per email per 15 minutes

export interface Registered { userId: string }
export async function register(db: Db, email: string, password: string): Promise<Registered> {
  if (!EMAIL_RE.test(email)) throw new AuthError("INVALID", "Enter a valid email address");
  const pwErrors = passwordErrors(password);
  if (pwErrors.length) throw new AuthError("WEAK_PASSWORD", pwErrors.join("; "));
  const existing = await db.query(`select 1 from users where lower(email) = lower($1) and deleted_at is null`, [email]);
  if (existing.rows.length) throw new AuthError("EMAIL_TAKEN", "An account with this email already exists");
  const hash = await hashPassword(password);
  const r = await db.query(`insert into users (email, password_hash, auth_provider) values ($1,$2,'password') returning id`, [email, hash]);
  return { userId: r.rows[0].id };
}

/** Failed attempts within the window, regardless of which password was tried, count toward lockout --
 *  this also naturally rate-limits guessing against an email that doesn't exist. */
async function isLockedOut(db: Db, email: string, now: Date): Promise<boolean> {
  const since = new Date(now.getTime() - WINDOW_MS).toISOString();
  const r = await db.query(`select count(*)::int c from login_attempts where lower(email)=lower($1) and success=false and at >= $2`, [email, since]);
  return r.rows[0].c >= MAX_ATTEMPTS;
}

export interface LoggedIn { token: string; userId: string; role: string; expiresAt: Date }
export async function login(db: Db, email: string, password: string, now = new Date(), userAgent?: string): Promise<LoggedIn> {
  if (await isLockedOut(db, email, now)) throw new AuthError("LOCKED_OUT", "Too many failed attempts. Try again later.");
  const u = (await db.query(`select id, password_hash, role from users where lower(email)=lower($1) and deleted_at is null`, [email])).rows[0];
  // Same generic error whether the email doesn't exist or the password is wrong: don't help an attacker enumerate accounts.
  const genericFail = async () => { await db.query(`insert into login_attempts (email, success) values ($1,false)`, [email]); throw new AuthError("INVALID_CREDENTIALS", "Incorrect email or password"); };
  if (!u || !u.password_hash) return genericFail();
  if (!(await verifyPassword(password, u.password_hash))) return genericFail();

  await db.query(`insert into login_attempts (email, success) values ($1,true)`, [email]);
  const { token, hash } = newToken();
  const expiresAt = new Date(now.getTime() + SESSION_TTL_MS);
  await db.query(`insert into sessions (user_id, token_hash, expires_at, user_agent) values ($1,$2,$3,$4)`, [u.id, hash, expiresAt, userAgent ?? null]);
  return { token, userId: u.id, role: u.role, expiresAt };
}

export async function logout(db: Db, token: string): Promise<void> {
  await db.query(`update sessions set revoked_at = now() where token_hash = $1 and revoked_at is null`, [hashToken(token)]);
}

/** Every unrevoked session for a user, so "log out everywhere" / a compromised-account response is possible. */
export async function logoutAll(db: Db, userId: string): Promise<number> {
  const r = await db.query(`update sessions set revoked_at = now() where user_id = $1 and revoked_at is null returning id`, [userId]);
  return r.rows.length;
}

export interface SessionUser { userId: string; role: string }
export async function sessionUser(db: Db, token: string, now = new Date()): Promise<SessionUser | null> {
  const r = await db.query(
    `select s.user_id, u.role from sessions s join users u on u.id = s.user_id
      where s.token_hash = $1 and s.revoked_at is null and s.expires_at > $2 and u.deleted_at is null`,
    [hashToken(token), now]);
  return r.rows[0] ? { userId: r.rows[0].user_id, role: r.rows[0].role } : null;
}

export async function changePassword(db: Db, userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const u = (await db.query(`select password_hash from users where id=$1`, [userId])).rows[0];
  if (!u?.password_hash || !(await verifyPassword(currentPassword, u.password_hash))) throw new AuthError("INVALID_CREDENTIALS", "Current password is incorrect");
  const errs = passwordErrors(newPassword);
  if (errs.length) throw new AuthError("WEAK_PASSWORD", errs.join("; "));
  await db.query(`update users set password_hash=$2, updated_at=now() where id=$1`, [userId, await hashPassword(newPassword)]);
  await logoutAll(db, userId);   // changing your password logs out every other session, including a stolen one
}
