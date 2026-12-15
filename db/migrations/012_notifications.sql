create table notification_prefs (
  user_id uuid not null references users(id) on delete cascade,
  channel text not null check (channel in ('email','whatsapp','in_app')),
  type text not null check (type in ('new_match','deadline','digest','readiness')),
  enabled boolean not null default true,
  primary key (user_id, channel, type)
);

create table notifications (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  channel text not null check (channel in ('email','whatsapp','in_app')),
  type text not null check (type in ('new_match','deadline','digest','readiness')),
  entity_type text,
  entity_id text,
  day_bucket text not null,
  payload jsonb not null,
  status text not null default 'queued' check (status in ('queued','sent','failed','skipped')),
  skip_reason text,
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  read_at timestamptz,
  unique (user_id, channel, type, entity_type, entity_id, day_bucket)
);
create index notifications_user_idx on notifications(user_id, created_at desc);
