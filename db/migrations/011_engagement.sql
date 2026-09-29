-- Saved opportunities, application tracking with per-requirement checklists.
create table saved_opportunities (
  user_id uuid not null references users(id) on delete cascade,
  opportunity_id int not null references opportunities(id) on delete cascade,
  saved_at timestamptz not null default now(),
  primary key (user_id, opportunity_id)
);

create table applications (
  id serial primary key,
  user_id uuid not null references users(id) on delete cascade,
  opportunity_id int not null references opportunities(id) on delete cascade,
  status text not null default 'saved'
    check (status in ('saved','interested','preparing','ready','applied','interview','accepted','rejected','withdrawn')),
  notes text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (user_id, opportunity_id)
);

-- One row per checklist item (a document or a language test) for a tracked application.
create table application_requirements (
  id serial primary key,
  application_id int not null references applications(id) on delete cascade,
  requirement_id int references requirements(id),   -- null for items not tied to a catalog requirement row
  kind text not null,                                 -- 'document' | 'language_test'
  label text not null,
  weight numeric(3,1) not null default 1,
  status text not null default 'missing' check (status in ('met','in_progress','missing','not_applicable')),
  linked_document_id int references documents(id),
  due_on date,
  updated_at timestamptz not null default now()
);
create index app_req_app_idx on application_requirements(application_id);
