-- Non-EU destinations: UK, Norway, Switzerland, Iceland, United States, Canada, Australia.
insert into countries (iso2, name, region_id, launch_destination, eu_member)
select v.iso2, v.name, r.id, true, false
from (values
  ('GB','United Kingdom','europe'),('NO','Norway','europe'),('CH','Switzerland','europe'),('IS','Iceland','europe'),
  ('US','United States','north-america'),('CA','Canada','north-america'),('AU','Australia','oceania')
) v(iso2, name, region)
join regions r on r.code = v.region
on conflict (iso2) do update set launch_destination = true;
