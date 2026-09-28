import type { Db } from "../db.js";

/** Best relation weight between the opportunity's field and any of the user's chosen/background fields. Exact match = 1. */
export async function bestFieldRelation(db: Db, opportunityFieldId: number, candidateFieldIds: number[]): Promise<number> {
  if (candidateFieldIds.includes(opportunityFieldId)) return 1;
  if (!candidateFieldIds.length) return 0;
  const r = await db.query(
    `select max(weight)::float as w from field_relations
      where (field_a = $1 and field_b = any($2::int[])) or (field_b = $1 and field_a = any($2::int[]))`,
    [opportunityFieldId, candidateFieldIds]);
  return r.rows[0]?.w ?? 0;
}
