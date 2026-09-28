import type { Db } from "../db.js";

export class CatalogError extends Error {
  constructor(public code: string, message: string, public details?: unknown) { super(message); }
}

export async function assertAdmin(db: Db, userId: string): Promise<void> {
  const r = await db.query(`select role from users where id = $1 and deleted_at is null`, [userId]);
  if (r.rows[0]?.role !== "admin") throw new CatalogError("FORBIDDEN", "Admin role required");
}

export async function audit(db: Db, actor: string | null, entity: string, id: string | number, change: object): Promise<void> {
  await db.query(`insert into audit_log (actor_id, entity, entity_id, change) values ($1,$2,$3,$4)`, [actor, entity, String(id), JSON.stringify(change)]);
}

export const slugify = (s: string) =>
  s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
