import type { Db } from "../db.js";
import { assertAdmin, CatalogError } from "./common.js";
import { recordVerification, type EntityType, type VStatus } from "./verification.js";
import { oppWhere, JOINS, SOURCE_SQL, FLAG_COLUMNS, gapsOf, tagsOf } from "../admin/data.js";

const STATUSES = ["verified", "needs_verification", "expired", "conflicting"];
const ENTITIES = ["opportunity", "requirement", "deadline"];
const show = (v: any): string => {
  if (v && typeof v === "object" && !Array.isArray(v)) {
    if ("value" in v && "scale" in v) return `${v.value} / ${v.scale}`;
    if (Array.isArray(v.countryIso2)) return v.countryIso2.join(", ");
  }
  return JSON.stringify(v);
};
const day = (v: any) => (v == null ? null : typeof v === "string" ? v.slice(0, 10) : v.toISOString().slice(0, 10));

export interface OppFilter { country?: string; q?: string; level?: string; source?: string; gap?: string; limit?: number; offset?: number }

export async function listOpps(db: Db, adminId: string, status?: string, ver?: string, f: OppFilter = {}) {
  await assertAdmin(db, adminId);
  const limit = Math.min(Math.max(Number(f.limit) || 100, 1), 200), offset = Math.max(Number(f.offset) || 0, 0);
  const full = oppWhere({ status: status || undefined, ver: ver || undefined, level: f.level, q: f.q, country: f.country, source: f.source, gap: f.gap });
  const noCountry = oppWhere({ status: status || undefined, ver: ver || undefined, level: f.level, q: f.q, source: f.source, gap: f.gap }, false);
  const rows = (await db.query(
    `select o.id, o.title, o.type, o.degree_level, o.status, o.verification_status, c.iso2, c.name as country, u.name as university, f.name as field,
            ${SOURCE_SQL} as source, ${FLAG_COLUMNS}
       from opportunities o ${JOINS} where ${full.sql} order by o.id desc limit ${limit} offset ${offset}`, full.params)).rows;
  const total = Number((await db.query(`select count(*)::int n from opportunities o ${JOINS} where ${full.sql}`, full.params)).rows[0].n);
  const byCountry = (await db.query(`select c.iso2, c.name, count(*)::int n from opportunities o ${JOINS} where ${noCountry.sql} group by c.iso2, c.name order by n desc, c.name`, noCountry.params)).rows;
  const opportunities = rows.map((r: any) => ({ id: r.id, title: r.title, type: r.type, degree_level: r.degree_level, status: r.status, verification_status: r.verification_status, iso2: r.iso2, country: r.country, university: r.university, field: r.field, source: r.source, gaps: gapsOf(r), tags: tagsOf(r) }));
  return { opportunities, total, byCountry };
}

export async function reviewView(db: Db, adminId: string, oppId: number) {
  await assertAdmin(db, adminId);
  const opp = (await db.query(
    `select o.id, o.title, o.type, o.status, o.verification_status, o.source_id, s.url as source_url
       from opportunities o left join sources s on s.id = o.source_id where o.id = $1`, [oppId])).rows[0];
  if (!opp) throw new CatalogError("NOT_FOUND", "Opportunity not found");

  const items: Array<{ entityType: EntityType; entityId: number; field: string; label: string; value: string; note?: string }> = [];
  const pd = (await db.query(`select tuition_amount, tuition_currency, tuition_period from program_details where opportunity_id=$1`, [oppId])).rows[0];
  if (pd?.tuition_amount != null) items.push({ entityType: "opportunity", entityId: oppId, field: "tuition", label: "Tuition", value: `${Number(pd.tuition_amount)} ${pd.tuition_currency} per ${pd.tuition_period}` });
  const sd = (await db.query(`select funding_type, amount, currency, amount_period from scholarship_details where opportunity_id=$1`, [oppId])).rows[0];
  if (sd?.amount != null) items.push({ entityType: "opportunity", entityId: oppId, field: "funding", label: "Funding", value: `${Number(sd.amount)} ${sd.currency} per ${sd.amount_period} (${sd.funding_type})` });
  for (const r of (await db.query(`select id, kind, operator, value, strictness, original_text from requirements where opportunity_id=$1 order by id`, [oppId])).rows)
    items.push({ entityType: "requirement", entityId: r.id, field: "value", label: `${r.kind} (${r.strictness})`, value: `${r.operator} ${show(r.value)}`, note: r.original_text ?? undefined });
  for (const d of (await db.query(`select id, type, closes_on::text as closes_on from deadlines where opportunity_id=$1 and closes_on is not null order by closes_on`, [oppId])).rows)
    items.push({ entityType: "deadline", entityId: d.id, field: "closes_on", label: `${d.type} deadline`, value: day(d.closes_on)! });

  const cur = (await db.query(
    `select entity_type, entity_id::int as id, field_name, status, checked_at, note, source_id from current_verification
      where (entity_type='opportunity' and entity_id=$1)
         or (entity_type='requirement' and entity_id in (select id from requirements where opportunity_id=$1))
         or (entity_type='deadline' and entity_id in (select id from deadlines where opportunity_id=$1))`, [oppId])).rows;
  const map = new Map(cur.map((r: any) => [`${r.entity_type}:${r.id}:${r.field_name}`, r]));
  const fields = items.map(i => {
    const c: any = map.get(`${i.entityType}:${i.entityId}:${i.field}`);
    return { ...i, status: (c?.status ?? "needs_verification") as VStatus, checkedAt: c?.checked_at ?? null, checkNote: c?.note ?? null, sourceId: c?.source_id ?? null };
  });

  const conflicts = (await db.query(
    `select id, entity_type, entity_id::int as entity_id, field_name, value_a, source_a, value_b, source_b from field_conflicts
      where resolved_at is null and (
        (entity_type='opportunity' and entity_id=$1)
         or (entity_type='requirement' and entity_id in (select id from requirements where opportunity_id=$1))
         or (entity_type='deadline' and entity_id in (select id from deadlines where opportunity_id=$1)))
      order by id`, [oppId])).rows;
  const ids = [...new Set([opp.source_id, ...conflicts.flatMap((c: any) => [c.source_a, c.source_b])].filter((x: any) => x != null))];
  const sources = ids.length ? (await db.query(`select id, url from sources where id = any($1::int[]) order by id`, [ids])).rows : [];
  return { opportunity: opp, fields, conflicts, sources };
}

export async function verifyField(db: Db, adminId: string, b: any): Promise<VStatus> {
  await assertAdmin(db, adminId);
  if (!ENTITIES.includes(b?.entityType)) throw new CatalogError("INVALID", "Unknown entity type");
  if (!STATUSES.includes(b?.status)) throw new CatalogError("INVALID", "Unknown status");
  if (!Number.isInteger(b?.entityId)) throw new CatalogError("INVALID", "entityId must be a whole number");
  if (typeof b?.fieldName !== "string" || !b.fieldName) throw new CatalogError("INVALID", "fieldName is required");
  if (b.sourceId != null && !Number.isInteger(b.sourceId)) throw new CatalogError("INVALID", "sourceId must be a whole number");
  if (b.sourceId != null && !(await db.query(`select 1 from sources where id=$1`, [b.sourceId])).rows.length) throw new CatalogError("NOT_FOUND", "Source not found");
  return recordVerification(db, { adminId, entityType: b.entityType, entityId: b.entityId, fieldName: b.fieldName, status: b.status, sourceId: b.sourceId ?? undefined, valueSnapshot: b.valueSnapshot, note: typeof b.note === "string" ? b.note.slice(0, 500) : undefined });
}
