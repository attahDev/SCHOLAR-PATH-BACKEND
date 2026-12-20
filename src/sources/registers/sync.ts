import type { Db } from "../../db.js";
import { archive } from "../../catalog/lifecycle.js";

// What a later import needs to know about a record: its reference and the few values that can change.
export interface Light { ref: string; durationMonths?: number; tuitionAmount?: number; tuitionCurrency?: string; tuitionPeriod?: string }
export interface SyncResult { updated: number; retired: number; retireNote?: string }

const lightOf = (m: { ref: string; record: any }): Light => ({ ref: m.ref, ...m.record.program });
export const toLight = (items: Array<{ ref: string; record: any }>): Light[] => items.map(lightOf);

// Keeps already-published imports in step with the register: updates changed fees and lengths, retires courses that have disappeared.
export async function syncExisting(db: Db, source: string, now: Light[], prevMapped: number | undefined, adminId: string): Promise<SyncResult> {
  const known = new Map<string, number>((await db.query(
    `select external_ref, opportunity_id from ingestion_staging where status = 'published' and opportunity_id is not null and external_ref like $1`, [`${source}:%`])).rows.map((r: any) => [r.external_ref, r.opportunity_id]));
  const out: SyncResult = { updated: 0, retired: 0 };
  if (!known.size) return out;

  // 1. Changed values
  const live = now.filter(l => known.has(l.ref));
  for (let i = 0; i < live.length; i += 1000) {
    const chunk = live.slice(i, i + 1000), ids = chunk.map(l => known.get(l.ref)!);
    const cur = new Map<number, any>((await db.query(
      `select opportunity_id, duration_months, tuition_amount::float8 as ta, tuition_currency as tc, tuition_period as tp from program_details where opportunity_id = any($1::int[])`, [ids])).rows.map((r: any) => [r.opportunity_id, r]));
    const verified = new Set<number>((await db.query(
      `select entity_id::int id from current_verification where entity_type = 'opportunity' and field_name = 'tuition' and status = 'verified' and entity_id = any($1::bigint[])`, [ids])).rows.map((r: any) => r.id));
    for (const l of chunk) {
      const id = known.get(l.ref)!, c = cur.get(id);
      if (!c) continue;
      let changed = false;
      if (l.durationMonths && l.durationMonths !== c.duration_months) { await db.query(`update program_details set duration_months = $2 where opportunity_id = $1`, [id, l.durationMonths]); changed = true; }
      if (l.tuitionAmount && !verified.has(id) && (l.tuitionAmount !== c.ta || l.tuitionCurrency !== c.tc || l.tuitionPeriod !== c.tp)) {
        await db.query(`update program_details set tuition_amount = $2, tuition_currency = $3, tuition_period = $4 where opportunity_id = $1`, [id, l.tuitionAmount, l.tuitionCurrency, l.tuitionPeriod]);
        await db.query(`insert into verification_records (entity_type, entity_id, field_name, status, note) values ('opportunity', $1, 'tuition', 'needs_verification', 'Changed in the official register. To be confirmed.')`, [id]);
        changed = true;
      }
      if (changed) { await db.query(`update opportunities set updated_at = now() where id = $1`, [id]); out.updated++; }
    }
  }

  // 2. Courses no longer in the register. Guarded, so a broken download cannot wipe the catalogue.
  const seen = new Set(now.map(l => l.ref));
  const gone = [...known].filter(([ref]) => !seen.has(ref));
  if (!gone.length) return out;
  if (prevMapped && now.length < 0.8 * prevMapped) { out.retireNote = `Nothing retired: this import had far fewer courses (${now.length}) than the last (${prevMapped}).`; return out; }
  if (gone.length > 0.2 * known.size) { out.retireNote = `Nothing retired: ${gone.length} courses are missing, which is more than 20% of the catalogue. Check the register.`; return out; }
  const ids = gone.map(([, id]) => id);
  const open = (await db.query(`select id from opportunities where id = any($1::int[]) and status <> 'archived'`, [ids])).rows.map((r: any) => r.id);
  for (const id of open) { await archive(db, id, adminId, "No longer in the official register"); out.retired++; }
  return out;
}
