import type { Db } from "../db.js";
import { usage } from "../entitlements.js";
import { AppsError } from "./common.js";

export const KEYS = ["q", "country", "type", "level"] as const;

export function cleanFilters(f: any): Record<string, string> {
  const out: Record<string, string> = {};
  for (const k of KEYS) {
    const v = f?.[k];
    if (typeof v === "string" && v.trim() && v.length <= 100) out[k] = v.trim();
  }
  return out;
}

export async function createSearch(db: Db, userId: string, name: string, filters: any): Promise<number> {
  const n = typeof name === "string" ? name.trim() : "";
  if (!n || n.length > 60) throw new AppsError("INVALID", "Give the search a name up to 60 characters");
  const clean = cleanFilters(filters);
  if (!Object.keys(clean).length) throw new AppsError("INVALID", "Pick at least one filter first");
  const lim = (await usage(db, userId, "saved_searches")).limit;
  const have = (await db.query(`select count(*)::int c from saved_searches where user_id=$1`, [userId])).rows[0].c;
  if (lim !== null && have >= lim) throw new AppsError("LIMIT_REACHED", "You've reached the Free plan's saved-searches limit. Upgrade to save more.");
  return (await db.query(`insert into saved_searches (user_id, name, filters) values ($1,$2,$3) returning id`, [userId, n, JSON.stringify(clean)])).rows[0].id;
}

export async function listSearches(db: Db, userId: string) {
  return (await db.query(`select id, name, filters, alerts, created_at from saved_searches where user_id=$1 order by created_at desc, id desc`, [userId])).rows;
}

export async function removeSearch(db: Db, userId: string, id: number): Promise<void> {
  const r = await db.query(`delete from saved_searches where id=$1 and user_id=$2 returning id`, [id, userId]);
  if (!r.rows.length) throw new AppsError("NOT_FOUND", "Saved search not found");
}

export async function setSearchAlerts(db: Db, userId: string, id: number, alerts: boolean): Promise<void> {
  const r = await db.query(`update saved_searches set alerts=$3 where id=$1 and user_id=$2 returning id`, [id, userId, !!alerts]);
  if (!r.rows.length) throw new AppsError("NOT_FOUND", "Saved search not found");
}
