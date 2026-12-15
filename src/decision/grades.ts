import type { Db } from "../db.js";

export const GRADE_MARGIN = 3;

export async function ukPct(db: Db, iso2: string | null, value: number, scale: number): Promise<number | null> {
  const sc = (await db.query(
    `select id from grade_scales where scale = $2 and (country_iso2 = $1 or country_iso2 is null) order by country_iso2 is null limit 1`, [iso2, scale])).rows[0];
  if (!sc) return null;
  const pts = (await db.query(`select value::float8 as v, uk_pct::float8 as p from grade_scale_points where scale_id = $1 order by value`, [sc.id])).rows as Array<{ v: number; p: number }>;
  if (pts.length < 2) return null;
  const x = Math.min(Math.max(value, pts[0].v), pts[pts.length - 1].v);
  for (let i = 1; i < pts.length; i++) {
    if (x <= pts[i].v) {
      const a = pts[i - 1], b = pts[i];
      return a.p + ((x - a.v) / (b.v - a.v)) * (b.p - a.p);
    }
  }
  return pts[pts.length - 1].p;
}
