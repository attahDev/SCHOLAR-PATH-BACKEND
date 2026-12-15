import type { Db } from "../db.js";
import type { Store } from "../storage/s3.js";
import { verifyPassword } from "../auth/password.js";
import { BetaError } from "./errors.js";

const SKIP = new Set(["sessions", "password_resets", "login_attempts"]);
const HIDE = new Set(["token_hash", "password_hash", "invite_token_hash"]);
const PRIORITY = ["user_id", "education_id", "application_id"];
const WHERE: Record<string, string> = {
  user_id: "user_id = $1",
  education_id: "education_id in (select id from education_records where user_id = $1)",
  application_id: "application_id in (select id from applications where user_id = $1)",
};

const strip = (row: Record<string, unknown>) => Object.fromEntries(Object.entries(row).filter(([k]) => !HIDE.has(k)));

export async function exportData(db: Db, userId: string) {
  const user = (await db.query(`select id, email, role, auth_provider, created_at from users where id=$1`, [userId])).rows[0];
  if (!user) throw new BetaError("NOT_FOUND", "Account not found");
  const found = (await db.query(
    `select table_name as t, column_name as c from information_schema.columns
      where table_schema = 'public' and column_name in ('user_id','education_id','application_id')`)).rows as Array<{ t: string; c: string }>;
  const pick = new Map<string, string>();
  for (const { t, c } of found) {
    if (SKIP.has(t)) continue;
    const cur = pick.get(t);
    if (!cur || PRIORITY.indexOf(c) < PRIORITY.indexOf(cur)) pick.set(t, c);
  }
  const data: Record<string, unknown[]> = {};
  for (const [t, c] of [...pick].sort()) {
    const rows = (await db.query(`select * from "${t}" where ${WHERE[c]}`, [userId])).rows;
    if (rows.length) data[t] = rows.map(strip);
  }
  const wl = (await db.query(`select name, country_iso2, interest, status, created_at from waitlist where lower(email)=lower($1)`, [user.email])).rows;
  if (wl.length) data.waitlist = wl;
  return { exportedAt: new Date().toISOString(), user, data };
}

export async function deleteAccount(db: Db, store: Store | null, userId: string, password: string): Promise<void> {
  const u = (await db.query(`select id, email, role, password_hash from users where id=$1`, [userId])).rows[0];
  if (!u) throw new BetaError("NOT_FOUND", "Account not found");
  if (u.role === "admin") throw new BetaError("FORBIDDEN", "Admin accounts can't be deleted here. Ask another admin to change your role first.");
  if (!u.password_hash || !(await verifyPassword(typeof password === "string" ? password : "", u.password_hash))) throw new BetaError("WRONG_PASSWORD", "That password is not correct");
  if (store) {
    const refs = (await db.query(`select storage_ref from documents where user_id=$1 and storage_ref like 'docs/%'`, [userId])).rows;
    for (const r of refs) await store.remove(r.storage_ref).catch(() => {});
  }
  await db.query(`delete from waitlist where lower(email)=lower($1)`, [u.email]);
  await db.query(`delete from login_attempts where lower(email)=lower($1)`, [u.email]);
  await db.query(`delete from users where id=$1`, [userId]);
}
