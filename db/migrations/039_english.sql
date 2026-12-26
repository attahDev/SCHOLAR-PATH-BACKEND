alter table opportunities add column if not exists title_en text;
create index if not exists opportunities_untranslated_idx on opportunities(id) where title_en is null and status = 'active';
