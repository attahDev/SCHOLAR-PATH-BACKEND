import type { Db } from "../db.js";
import { assertAdmin, audit, CatalogError } from "../catalog/common.js";

const FLAG = "paused";

const origin = (s: string) => `case split_part(coalesce(${s}.external_ref, ''), ':', 1) when 'cricos' then 'cricos' when 'scorecard' then 'scorecard' when '' then case ${s}.origin when 'manual' then 'manual' else 'crawler' end else 'crawler' end`;
const country = (s: string) => `upper(coalesce(${s}.extracted->>'countryIso2', ${s}.extracted->'university'->>'countryIso2', ''))`;
export const stagedKey = (s: string) => `(${origin(s)}) || ':' || ${country(s)}`;

export const paused = async (db: Db): Promise<string[]> => (await db.query(`select value from app_flags where key = $1`, [FLAG])).rows[0]?.value ?? [];

export async function supply(db: Db, adminId: string) {
  await assertAdmin(db, adminId);
  const rows = (await db.query(
    `with waiting as (
       select ${origin("s")} source, ${country("s")} iso, count(*)::int n from ingestion_staging s where s.status = 'pending' group by 1, 2
     ), live as (
       select coalesce(x.source, 'manual') source, c.iso2 iso, count(*)::int n
         from opportunities o join countries c on c.id = o.country_id
         left join (select distinct on (s.opportunity_id) s.opportunity_id, ${origin("s")} source from ingestion_staging s where s.opportunity_id is not null order by s.opportunity_id, s.id) x on x.opportunity_id = o.id
        where o.status = 'active' group by 1, 2
     ), unread as (
       select 'crawler' source, w.country_iso2 iso, count(*)::int n from watch_pages w
        where w.kind = 'programme' and w.status = 'active' and w.last_checked_at is null group by 2
     )
     select k.source, k.iso, c.name country, coalesce(l.n, 0) live, coalesce(p.n, 0) waiting, coalesce(u.n, 0) unread
       from (select source, iso from waiting union select source, iso from live union select source, iso from unread) k
       left join countries c on c.iso2 = k.iso
       left join waiting p on p.source = k.source and p.iso = k.iso
       left join live l on l.source = k.source and l.iso = k.iso
       left join unread u on u.source = k.source and u.iso = k.iso
      order by coalesce(p.n, 0) + coalesce(l.n, 0) desc, coalesce(u.n, 0) desc, c.name`)).rows;
  const off = new Set(await paused(db));
  return { rows: rows.map((r: any) => ({ ...r, paused: off.has(`${r.source}:${r.iso}`) })) };
}

export async function setPaused(db: Db, adminId: string, source: string, iso: string, off: boolean): Promise<void> {
  await assertAdmin(db, adminId);
  if (!["cricos", "scorecard", "crawler"].includes(source) || !/^[A-Z]{2}$/.test(iso)) throw new CatalogError("INVALID", "Unknown source or country");
  const set = new Set(await paused(db));
  if (off) set.add(`${source}:${iso}`); else set.delete(`${source}:${iso}`);
  await db.query(`insert into app_flags (key, value) values ($1, $2::jsonb) on conflict (key) do update set value = excluded.value`, [FLAG, JSON.stringify([...set])]);
  await audit(db, adminId, "supply", 0, { source, iso, paused: off });
}
