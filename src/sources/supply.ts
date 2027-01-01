import type { Db } from "../db.js";
import { assertAdmin } from "../catalog/common.js";

const origin = (s: string) => `case split_part(coalesce(${s}.external_ref, ''), ':', 1) when 'cricos' then 'cricos' when 'scorecard' then 'scorecard' when 'duo' then 'duo' when 'mur' then 'mur' when 'polon' then 'polon' when 'monmaster' then 'monmaster' when 'uk' then 'uk' when 'susa' then 'susa' when 'konfo' then 'konfo' when 'wahl' then 'wahl' when 'dbh' then 'dbh' when 'studyintaiwan' then 'studyintaiwan' when 'studyinkorea' then 'studyinkorea' when 'capes' then 'capes' when 'aikos' then 'aikos' when '' then case ${s}.origin when 'manual' then 'manual' else 'crawler' end else 'crawler' end`;
const country = (s: string) => `upper(coalesce(${s}.extracted->>'countryIso2', ${s}.extracted->'university'->>'countryIso2', ''))`;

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
  return { rows };
}
