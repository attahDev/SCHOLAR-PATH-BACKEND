-- School-wide admissions rules, read once per school and shared with its programmes.
create table school_policy_pages (
  id serial primary key,
  university_id int not null references universities(id) on delete cascade,
  watch_page_id int references watch_pages(id) on delete set null,
  url text not null unique,
  extracted jsonb not null,
  confidence numeric(3,2) not null,
  extracted_at timestamptz not null default now()
);
create index school_policy_pages_uni on school_policy_pages (university_id);

-- A requirement that a programme inherited from its school, so it can be refreshed or removed without touching the programme's own rules.
alter table requirements add column inherited_from_school int references universities(id) on delete set null;
create index requirements_inherited on requirements (inherited_from_school) where inherited_from_school is not null;

alter table watch_pages drop constraint if exists watch_pages_kind_check;
alter table watch_pages add constraint watch_pages_kind_check check (kind in ('programme','index','sitemap','policy'));
