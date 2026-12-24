import type { Db } from "../db.js";

export async function bestFieldRelation(db: Db, opportunityFieldId: number, candidateFieldIds: number[]): Promise<number> {
  if (candidateFieldIds.includes(opportunityFieldId)) return 1;
  if (!candidateFieldIds.length) return 0;
  const r = await db.query(
    `select max(weight)::float as w from field_relations
      where (field_a = $1 and field_b = any($2::int[])) or (field_b = $1 and field_a = any($2::int[]))`,
    [opportunityFieldId, candidateFieldIds]);
  if (r.rows[0]?.w != null) return r.rows[0].w;
  const family = await db.query(
    `select 1 from fields a join fields b on coalesce(a.parent_id,a.id)=coalesce(b.parent_id,b.id)
      where a.id = $1 and b.id = any($2::int[]) limit 1`,
    [opportunityFieldId, candidateFieldIds]);
  return family.rows.length ? 0.5 : 0;
}
