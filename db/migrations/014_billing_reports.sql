-- Provider plan mapping for recurring billing, and the user error-report workflow (spec §33).
alter table plans add column if not exists provider_plan_code text;

create table error_reports (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  opportunity_id int not null references opportunities(id) on delete cascade,
  kind text not null check (kind in ('incorrect_info','expired','broken_link','incorrect_deadline','incorrect_eligibility','duplicate','suspicious')),
  message text,
  status text not null default 'open' check (status in ('open','reviewing','resolved','dismissed')),
  admin_note text,
  resolved_by uuid references users(id),
  created_at timestamptz not null default now(),
  resolved_at timestamptz
);
create index error_reports_status_idx on error_reports(status, created_at);
