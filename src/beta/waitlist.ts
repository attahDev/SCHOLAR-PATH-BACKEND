import type { Db } from "../db.js";
import type { Sender } from "../notify/sender.js";
import { newToken, hashToken } from "../auth/tokens.js";
import { assertAdmin } from "../catalog/common.js";
import { BetaError } from "./errors.js";

const MAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const DAY = 864e5;
export const INVITE_DAYS = 14;
export const cap = () => Math.max(Number(process.env.BETA_MAX) || 50, 0);
const clean = (v: any, n: number) => (typeof v === "string" ? v.trim().slice(0, n) : "");

export async function joinWaitlist(db: Db, mail: Sender, b: any): Promise<void> {
  const email = clean(b?.email, 200).toLowerCase();
  if (!MAIL.test(email)) throw new BetaError("INVALID", "Enter a valid email address");
  if (b?.consent !== true) throw new BetaError("CONSENT_REQUIRED", "Please agree to be emailed about your invite");
  let iso: string | null = clean(b.country, 2).toUpperCase() || null;
  if (iso && !(await db.query(`select 1 from countries where iso2=$1`, [iso])).rows.length) iso = null;
  const r = await db.query(
    `insert into waitlist (email, name, country_iso2, interest) values ($1,$2,$3,$4) on conflict ((lower(email))) do nothing returning id`,
    [email, clean(b.name, 100) || null, iso, clean(b.interest, 200) || null]);
  if (!r.rows.length) return;
  try {
    await mail.send(email, "email", "You're on the ScholarPath waitlist", "Thanks for joining. We're letting people in a few at a time, and we'll email you a personal invite link when it's your turn. Nothing else to do for now.");
  } catch (e: any) {
    console.error("waitlist email failed:", e?.message);
  }
}

export async function listWaitlist(db: Db, adminId: string, status?: string) {
  await assertAdmin(db, adminId);
  const rows = (await db.query(
    `select id, email, name, country_iso2, interest, status, created_at, invited_at, invite_expires_at from waitlist
      where ($1::text is null or status = $1) order by created_at, id limit 500`, [status || null])).rows;
  const counts = Object.fromEntries((await db.query(`select status, count(*)::int n from waitlist group by status`)).rows.map((r: any) => [r.status, r.n]));
  return { entries: rows, counts: { waiting: 0, invited: 0, joined: 0, removed: 0, ...counts } };
}

export async function inviteBatch(db: Db, mail: Sender, adminId: string, b: any) {
  await assertAdmin(db, adminId);
  const base = (process.env.APP_URL ?? "").replace(/\/$/, "");
  if (!base) throw new BetaError("NOT_CONFIGURED", "Set APP_URL before sending invites, so the links point to your site");
  const ids: number[] = Array.isArray(b?.ids) ? b.ids.filter((x: any) => Number.isInteger(x)).slice(0, 50) : [];
  const rows = ids.length
    ? (await db.query(`select id, email, status from waitlist where id = any($1::int[]) and status in ('waiting','invited') order by created_at, id`, [ids])).rows
    : (await db.query(`select id, email, status from waitlist where status = 'waiting' order by created_at, id limit $1`, [Math.min(Math.max(Number(b?.count) || 0, 1), 50)])).rows;
  const failed: Array<{ id: number; email: string; error: string }> = [];
  const used = (await db.query(`select count(*)::int n from waitlist where status in ('invited','joined')`)).rows[0].n;
  let left = Math.max(cap() - used, 0);
  let invited = 0;
  for (const r of rows) {
    if (r.status === "waiting") {
      if (left <= 0) { failed.push({ id: r.id, email: r.email, error: `Beta is full at ${cap()} people` }); continue; }
      left--;
    }
    const { token, hash } = newToken();
    await db.query(`update waitlist set status='invited', invite_token_hash=$2, invited_at=now(), invite_expires_at=$3 where id=$1`, [r.id, hash, new Date(Date.now() + INVITE_DAYS * DAY)]);
    try {
      await mail.send(r.email, "email", "Your ScholarPath invite", `You're in. Create your account here:\n\n${base}/register?invite=${token}\n\nThe link works for ${INVITE_DAYS} days and only for this email address.`);
      invited++;
    } catch (e: any) {
      failed.push({ id: r.id, email: r.email, error: e?.message ?? "Could not send" });
    }
  }
  return { invited, failed };
}

export async function removeEntry(db: Db, adminId: string, id: number): Promise<void> {
  await assertAdmin(db, adminId);
  const r = await db.query(`update waitlist set status='removed', invite_token_hash=null where id=$1 returning id`, [id]);
  if (!r.rows.length) throw new BetaError("NOT_FOUND", "Waitlist entry not found");
}

export async function inviteInfo(db: Db, token: string): Promise<{ email: string }> {
  const r = (await db.query(`select email, status, invite_expires_at from waitlist where invite_token_hash=$1`, [hashToken(typeof token === "string" ? token : "")])).rows[0];
  if (!r || r.status !== "invited" || new Date(r.invite_expires_at) < new Date()) throw new BetaError("INVITE_INVALID", "This invite link is invalid, already used, or has expired");
  return { email: r.email };
}

export async function claimInvite(db: Db, token: string, userId: string): Promise<void> {
  await db.query(`update waitlist set status='joined', joined_user_id=$2, invite_token_hash=null where invite_token_hash=$1 and status='invited'`, [hashToken(token), userId]);
}

export async function spots(db: Db) {
  const n = (await db.query(`select count(*)::int n from users where deleted_at is null and role <> 'admin'`)).rows[0].n;
  const max = cap();
  return { max, left: Math.max(max - n, 0) };
}
