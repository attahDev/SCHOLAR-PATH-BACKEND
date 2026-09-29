-- Notification preferences and a log of what was (or would be) sent, kept idempotent per trigger.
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
  entity_type text,                 -- 'opportunity' | 'application' | null (digests have no single entity)
  entity_id text,
  -- Identifies *which instance* of a recurring trigger this is (a deadline threshold like '7',
  -- an ISO week for digests, 'once' for a one-time alert) so the same thing is never sent twice.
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
