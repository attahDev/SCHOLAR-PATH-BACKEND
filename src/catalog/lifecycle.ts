import type { Db } from "../db.js";
import { assertAdmin, audit, CatalogError } from "./common.js";

/** draft -> active. Active opportunities are visible to the matching engine. */
export async function activate(db: Db, oppId: number, adminId: string): Promise<void> {
  await assertAdmin(db, adminId);
  const o = (await db.query(`select status, source_id, application_url from opportunities where id = $1`, [oppId])).rows[0];
  if (!o) throw new CatalogError("NOT_FOUND", "Opportunity not found");
  if (o.status !== "draft" && o.status !== "expired") throw new CatalogError("INVALID_STATE", `Cannot activate a ${o.status} opportunity`);
  if (!o.source_id) throw new CatalogError("NO_SOURCE", "Every opportunity needs a source before it goes live");
  if (o.status === "expired") {
    const open = (await db.query(`select 1 from deadlines where opportunity_id = $1 and (rolling or closes_on is null or closes_on >= current_date)`, [oppId])).rows.length;
    if (!open) throw new CatalogError("DEADLINE_PASSED", "Add a current deadline or intake before reactivating");
  }
  await db.query(`update opportunities set status = 'active', updated_at = now() where id = $1`, [oppId]);
  await audit(db, adminId, "opportunity", oppId, { status: "active" });
}

export async function archive(db: Db, oppId: number, adminId: string, reason: string): Promise<void> {
  await assertAdmin(db, adminId);
  await db.query(`update opportunities set status = 'archived', updated_at = now() where id = $1`, [oppId]);
  await audit(db, adminId, "opportunity", oppId, { status: "archived", reason });
}

/**
 * Marks active opportunities expired once EVERY deadline has passed.
 * A rolling deadline, or a deadline with no date, keeps the opportunity open.
 * A passed scholarship deadline alone does not expire a program whose admission deadline is still open.
 */
export async function expireOverdue(db: Db, now: Date): Promise<number[]> {
  const r = await db.query(
    `update opportunities o set status = 'expired', updated_at = now()
      where o.status = 'active'
        and exists (select 1 from deadlines d where d.opportunity_id = o.id)
        and not exists (select 1 from deadlines d where d.opportunity_id = o.id and (d.rolling or d.closes_on is null or d.closes_on >= $1::date))
      returning o.id`, [now.toISOString().slice(0, 10)]);
  for (const x of r.rows) await audit(db, null, "opportunity", x.id, { status: "expired", reason: "all deadlines passed" });
  return r.rows.map((x: any) => x.id);
}
