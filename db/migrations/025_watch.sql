create table watch_pages (
  id serial primary key,
  url text not null unique,
  kind text not null default 'programme' check (kind in ('programme','index','sitemap')),
  school text,
  country_iso2 text,
  source_type text not null default 'university'
    check (source_type in ('university','government','scholarship_org','admissions_portal','intl_student_portal','third_party')),
  path_filter text,
  status text not null default 'active' check (status in ('active','paused','blocked','failing')),
  content_hash text,
  last_checked_at timestamptz,
  extracted_at timestamptz,
  fail_count int not null default 0,
  last_error text,
  created_at timestamptz not null default now()
);
create index watch_due_idx on watch_pages(status, last_checked_at);

create table source_changes (
  id serial primary key,
  opportunity_id int not null references opportunities(id) on delete cascade,
  page_id int references watch_pages(id) on delete set null,
  diff jsonb not null,
  status text not null default 'open' check (status in ('open','dismissed','done')),
  resolved_by uuid references users(id),
  resolved_at timestamptz,
  note text,
  created_at timestamptz not null default now()
);
create index source_changes_open_idx on source_changes(status, created_at);
