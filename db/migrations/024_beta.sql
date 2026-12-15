create table waitlist (
  id serial primary key,
  email text not null,
  name text,
  country_iso2 char(2),
  interest text,
  status text not null default 'waiting' check (status in ('waiting','invited','joined','removed')),
  invite_token_hash text unique,
  invited_at timestamptz,
  invite_expires_at timestamptz,
  joined_user_id uuid references users(id) on delete set null,
  created_at timestamptz not null default now()
);
create unique index waitlist_email_uq on waitlist ((lower(email)));
create index waitlist_status_idx on waitlist(status, created_at);

create table feedback (
  id serial primary key,
  user_id uuid references users(id) on delete cascade,
  kind text not null check (kind in ('idea','problem','praise','other')),
  message text not null,
  page text,
  status text not null default 'new' check (status in ('new','seen','done')),
  created_at timestamptz not null default now()
);
create index feedback_status_idx on feedback(status, created_at desc);

alter table consents add column version text;
