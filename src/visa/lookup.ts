import type { Db } from "../db.js";
import { AppsError } from "../apps/common.js";

export interface Who { age?: number | null; nationality?: string | null; degree?: string | null }

const fits = (i: any, w: Who) => {
  if (i.min_age != null && w.age != null && w.age < i.min_age) return false;
  if (i.max_age != null && w.age != null && w.age >= i.max_age) return false;
  if (i.nationality_iso2 && w.nationality && !i.nationality_iso2.includes(w.nationality)) return false;
  if (i.degree_iso2 && w.degree && !i.degree_iso2.includes(w.degree)) return false;
  return true;
};

const unsure = (i: any, w: Who) =>
  (i.min_age != null || i.max_age != null) && w.age == null
  || !!i.nationality_iso2 && !w.nationality
  || !!i.degree_iso2 && !w.degree;

export async function visaFor(db: Db, oppId: number, w: Who) {
  const opp = (await db.query(`select o.country_id, c.iso2, c.name from opportunities o join countries c on c.id = o.country_id where o.id = $1`, [oppId])).rows[0];
  if (!opp) throw new AppsError("NOT_FOUND", "Opportunity not found");
  const rules = (await db.query(`select * from visa_rules where country_id = $1 and active order by id`, [opp.country_id])).rows;
  const out = [];
  for (const r of rules) {
    const items = (await db.query(`select * from visa_items where rule_id = $1 order by sort, id`, [r.id])).rows
      .filter((i: any) => fits(i, w))
      .map((i: any) => ({
        kind: i.kind, label: i.label, route: i.route,
        amount: i.amount == null ? null : Number(i.amount), currency: i.currency, period: i.period,
        sourceUrl: i.source_url, needsInfo: unsure(i, w),
      }));
    out.push({ title: r.title, summary: r.summary, sourceUrl: r.source_url, verification: r.verification, verifiedAt: r.verified_at, items });
  }
  const origin = w.nationality ? String(w.nationality).toUpperCase() : null;
  const offices = origin ? (await db.query(
    `select name, city, address, website, covers, source_url from visa_offices where country_id = $1 and origin_iso2 = $2 order by sort, id`, [opp.country_id, origin])).rows
    .map((o: any) => ({ name: o.name, city: o.city, address: o.address, website: o.website, covers: o.covers, sourceUrl: o.source_url })) : [];
  return {
    country: { iso2: opp.iso2, name: opp.name },
    rules: out,
    offices,
    officesNote: origin && !offices.length ? "No local office is listed for your country yet. Use the official source link above." : null,
    disclaimer: "This is guidance, not official fact. Rules and amounts change, so always check the official source and the visa office before you apply.",
  };
}
