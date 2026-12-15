create table events (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  props jsonb not null default '{}',
  at timestamptz not null default now()
);
create index events_name_idx on events(name, at);
create index events_user_idx on events(user_id, name);
