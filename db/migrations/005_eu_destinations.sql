-- Launch destinations widened from 5 countries to all 27 EU member states.
-- Kept as a new migration so databases that already applied 003 upgrade cleanly.
alter table countries add column eu_member boolean not null default false;

insert into countries (iso2, name, region_id, launch_destination, eu_member)
select v.iso2, v.name, r.id, true, true
from (values
  ('AT','Austria'),('BE','Belgium'),('BG','Bulgaria'),('HR','Croatia'),('CY','Cyprus'),
  ('CZ','Czechia'),('DK','Denmark'),('EE','Estonia'),('FR','France'),('GR','Greece'),
  ('IE','Ireland'),('IT','Italy'),('LV','Latvia'),('LT','Lithuania'),('LU','Luxembourg'),
  ('MT','Malta'),('PL','Poland'),('PT','Portugal'),('SK','Slovakia'),('SI','Slovenia'),('ES','Spain')
) v(iso2, name)
cross join (select id from regions where code = 'europe') r
on conflict (iso2) do nothing;

-- Countries already seeded in 003 that are EU members
update countries
   set eu_member = true, launch_destination = true
 where iso2 in ('DE','NL','SE','FI','RO','HU');
