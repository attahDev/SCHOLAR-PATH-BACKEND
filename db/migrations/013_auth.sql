create table sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  token_hash text not null unique,
  created_at timestamptz not null default now(),
  expires_at timestamptz not null,
  revoked_at timestamptz,
  user_agent text
);
create index sessions_user_idx on sessions(user_id) where revoked_at is null;

create table login_attempts (
  id bigserial primary key,
  email text not null,
  success boolean not null,
  at timestamptz not null default now()
);
create index login_attempts_email_idx on login_attempts(lower(email), at desc);
