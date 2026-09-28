import type { Db } from "../db.js";
import { assertAdmin, audit, CatalogError } from "./common.js";

export type VStatus = "verified" | "needs_verification" | "expired" | "conflicting";
export type EntityType = "opportunity" | "requirement" | "deadline";

export async function oppIdFor(db: Db, t: EntityType, id: number): Promise<number> {
  const sql = t === "opportunity" ? `select id from opportunities where id = $1`
    : t === "requirement" ? `select opportunity_id as id from requirements where id = $1`
    : `select opportunity_id as id from deadlines where id = $1`;
  const r = await db.query(sql, [id]);
  if (!r.rows[0]) throw new CatalogError("NOT_FOUND", `${t} ${id} not found`);
  return r.rows[0].id;
}

/** The fields whose accuracy the engine depends on. Their status drives the opportunity's overall status. */
async function criticalFields(db: Db, oppId: number): Promise<Array<[EntityType, number, string]>> {
  const out: Array<[EntityType, number, string]> = [];
  if ((await db.query(`select 1 from program_details where opportunity_id = $1 and tuition_amount is not null`, [oppId])).rows.length) out.push(["opportunity", oppId, "tuition"]);
  if ((await db.query(`select 1 from scholarship_details where opportunity_id = $1 and amount is not null`, [oppId])).rows.length) out.push(["opportunity", oppId, "funding"]);
  for (const r of (await db.query(`select id from requirements where opportunity_id = $1`, [oppId])).rows) out.push(["requirement", r.id, "value"]);
  for (const d of (await db.query(`select id from deadlines where opportunity_id = $1 and closes_on is not null`, [oppId])).rows) out.push(["deadline", d.id, "closes_on"]);
  return out;
}

/** Derives the headline status from field-level records. Conflicting > expired > needs_verification > verified. */
export async function refreshStatus(db: Db, oppId: number): Promise<VStatus> {
  const crit = await criticalFields(db, oppId);
  const cur = await db.query(
    `select entity_type, entity_id::int as id, field_name, status, checked_at from current_verification
      where (entity_type = 'opportunity' and entity_id = $1)
         or (entity_type = 'requirement' and entity_id in (select id from requirements where opportunity_id = $1))
         or (entity_type = 'deadline' and entity_id in (select id from deadlines where opportunity_id = $1))`, [oppId]);
  const map = new Map(cur.rows.map((r: any) => [`${r.entity_type}:${r.id}:${r.field_name}`, r]));
  const st = crit.map(([t, id, f]) => (map.get(`${t}:${id}:${f}`) as any)?.status as VStatus | undefined ?? "needs_verification");
  let status: VStatus = "needs_verification";
  if (st.includes("conflicting")) status = "conflicting";
  else if (st.includes("expired")) status = "expired";
  else if (st.length > 0 && st.every(s => s === "verified")) status = "verified";
  const verifiedAt = status === "verified"
    ? new Date(Math.max(...crit.map(([t, id, f]) => new Date((map.get(`${t}:${id}:${f}`) as any).checked_at).getTime()))).toISOString() : null;
  await db.query(`update opportunities set verification_status = $2, verified_at = $3, updated_at = now() where id = $1`, [oppId, status, verifiedAt]);
  return status;
}

export interface VerifyInput {
  adminId: string; entityType: EntityType; entityId: number; fieldName: string;
  status: VStatus; sourceId?: number; valueSnapshot?: unknown; note?: string; at?: Date;
}
export async function recordVerification(db: Db, i: VerifyInput): Promise<VStatus> {
  await assertAdmin(db, i.adminId);
  const oppId = await oppIdFor(db, i.entityType, i.entityId);
  await db.query(
    `insert into verification_records (entity_type, entity_id, field_name, value_snapshot, source_id, status, verified_by, checked_at, note)
     values ($1,$2,$3,$4,$5,$6,$7,$8,$9)`,
    [i.entityType, i.entityId, i.fieldName, i.valueSnapshot === undefined ? null : JSON.stringify(i.valueSnapshot), i.sourceId ?? null, i.status, i.adminId, i.at ?? new Date(), i.note ?? null]);
  await audit(db, i.adminId, "verification", `${i.entityType}:${i.entityId}:${i.fieldName}`, { status: i.status, note: i.note });
  return refreshStatus(db, oppId);
}

export async function flagConflict(db: Db, a: { adminId: string; entityType: EntityType; entityId: number; fieldName: string; valueA: unknown; sourceA?: number; valueB: unknown; sourceB?: number }): Promise<number> {
  await assertAdmin(db, a.adminId);
  const r = await db.query(
    `insert into field_conflicts (entity_type, entity_id, field_name, value_a, source_a, value_b, source_b) values ($1,$2,$3,$4,$5,$6,$7) returning id`,
    [a.entityType, a.entityId, a.fieldName, JSON.stringify(a.valueA), a.sourceA ?? null, JSON.stringify(a.valueB), a.sourceB ?? null]);
  await recordVerification(db, { adminId: a.adminId, entityType: a.entityType, entityId: a.entityId, fieldName: a.fieldName, status: "conflicting", note: "Sources disagree" });
  return r.rows[0].id;
}

export async function resolveConflict(db: Db, a: { adminId: string; conflictId: number; resolvedValue: unknown; sourceId: number }): Promise<VStatus> {
  await assertAdmin(db, a.adminId);
  const c = (await db.query(`select entity_type, entity_id::int as entity_id, field_name from field_conflicts where id = $1 and resolved_at is null`, [a.conflictId])).rows[0];
  if (!c) throw new CatalogError("NOT_FOUND", "Open conflict not found");
  await db.query(`update field_conflicts set resolved_value = $2, resolved_by = $3, resolved_at = now() where id = $1`, [a.conflictId, JSON.stringify(a.resolvedValue), a.adminId]);
  return recordVerification(db, { adminId: a.adminId, entityType: c.entity_type, entityId: c.entity_id, fieldName: c.field_name, status: "verified", sourceId: a.sourceId, valueSnapshot: a.resolvedValue, note: "Conflict resolved" });
}

/** Demote verified fields that have not been re-checked recently. Run nightly from the `verify` queue. */
export async function markStale(db: Db, now: Date, maxAgeDays: number): Promise<number> {
  const cutoff = new Date(now.getTime() - maxAgeDays * 864e5);
  const stale = (await db.query(
    `select entity_type, entity_id::int as id, field_name from current_verification where status = 'verified' and checked_at < $1`, [cutoff])).rows;
  const touched = new Set<number>();
  for (const s of stale) {
    await db.query(`insert into verification_records (entity_type, entity_id, field_name, status, checked_at, note) values ($1,$2,$3,'needs_verification',$4,$5)`,
      [s.entity_type, s.id, s.field_name, now, `Not re-checked in ${maxAgeDays} days`]);
    touched.add(await oppIdFor(db, s.entity_type, s.id));
  }
  for (const id of touched) await refreshStatus(db, id);
  return stale.length;
}
