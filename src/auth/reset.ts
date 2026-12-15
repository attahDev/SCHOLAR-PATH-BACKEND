import { randomBytes } from "node:crypto";
import type { Db } from "../db.js";
import type { Sender } from "../notify/sender.js";
import { passwordErrors, hashPassword } from "./password.js";
import { logoutAll, AuthError } from "./service.js";
import { hashToken } from "./tokens.js";

const TTL = 60 * 60 * 1000;
const MAX = 3;
const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export async function requestReset(db: Db, email: string, mail: Sender, now = new Date()): Promise<void> {
  if (!MAIL.test(email ?? "")) return;
  const u = (await db.query(`select id from users where lower(email)=lower($1) and deleted_at is null and password_hash is not null`, [email])).rows[0];
  if (!u) return;
  const since = new Date(now.getTime() - TTL);
  const n = (await db.query(`select count(*)::int c from password_resets where user_id=$1 and created_at >= $2`, [u.id, since])).rows[0].c;
  if (n >= MAX) return;
  const raw = randomBytes(32).toString("base64url");
  await db.query(`insert into password_resets (user_id, token_hash, expires_at) values ($1,$2,$3)`, [u.id, hashToken(raw), new Date(now.getTime() + TTL)]);
  const base = (process.env.APP_URL ?? "http://localhost:5173").replace(/\/$/, "");
  try {
    await mail.send(email, "email", "Reset your ScholarPath password", `Use this link to choose a new password. It works for one hour and only once.\n\n${base}/reset?token=${raw}\n\nIf you didn't ask for this, ignore this email.`);
  } catch (e: any) {
    console.error("reset email failed:", e?.message);
  }
}

export async function resetPassword(db: Db, token: string, pw: string, now = new Date()): Promise<void> {
  const r = (await db.query(`select id, user_id from password_resets where token_hash=$1 and used_at is null and expires_at > $2`, [hashToken(token ?? ""), now])).rows[0];
  if (!r) throw new AuthError("INVALID_TOKEN", "This reset link is invalid or has expired");
  const errs = passwordErrors(pw);
  if (errs.length) throw new AuthError("WEAK_PASSWORD", errs.join("; "));
  await db.query(`update users set password_hash=$2, updated_at=now() where id=$1`, [r.user_id, await hashPassword(pw)]);
  await db.query(`update password_resets set used_at=now() where user_id=$1 and used_at is null`, [r.user_id]);
  await db.query(`delete from login_attempts where lower(email) = (select lower(email) from users where id=$1)`, [r.user_id]);
  await logoutAll(db, r.user_id);
}
