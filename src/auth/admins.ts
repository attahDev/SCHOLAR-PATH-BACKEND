// Lets an existing admin list accounts and give or remove the admin role.
import type { Db } from "../db.js";
import { assertAdmin, audit, CatalogError } from "../catalog/common.js";

export async function listUsers(db: Db, adminId: string, q = "") {
  await assertAdmin(db, adminId);
  const term = q.trim().toLowerCase().slice(0, 100);
  const rows = (await db.query(
    `select id, email, role, created_at from users
      where deleted_at is null and email <> 'system@scholarpath.internal' and ($1 = '' or strpos(lower(email), $1) > 0)
      order by (role = 'admin') desc, created_at desc limit 100`, [term])).rows;
  return { users: rows };
}

export async function setRole(db: Db, adminId: string, userId: string, role: string) {
  await assertAdmin(db, adminId);
  if (role !== "admin" && role !== "student") throw new CatalogError("INVALID", "Role must be admin or student");
  if (userId === adminId && role !== "admin") throw new CatalogError("INVALID", "You cannot remove your own admin role");
  const user = (await db.query(`select id, email, role from users where id::text = $1 and deleted_at is null and email <> 'system@scholarpath.internal'`, [userId])).rows[0];
  if (!user) throw new CatalogError("NOT_FOUND", "User not found");
  if (user.role !== role) {
    await db.query(`update users set role = $2, updated_at = now() where id = $1`, [user.id, role]);
    await audit(db, adminId, "user_role", user.id, { email: user.email, from: user.role, to: role });
  }
  return { id: user.id, email: user.email, role };
}
