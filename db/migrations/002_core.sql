-- Identity, profile shell, consent, billing/entitlements, jobs, audit, config.
create table users (
  id uuid primary key default gen_random_uuid(),
  email text not null,
  password_hash text,
  auth_provider text not null default 'password' check (auth_provider in ('password','google')),
  role text not null default 'student' check (role in ('student','admin')),
  first_useful_opportunity_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz
);
create unique index users_email_uq on users (lower(email)) where deleted_at is null;

create table user_profiles (
  user_id uuid primary key references users(id) on delete cascade,
  full_name text,
  citizenship_country_id int references countries(id),
  residence_country_id int references countries(id),
  city text,
  whatsapp_number text,
  academic_status text,
  onboarding_step smallint not null default 0,
  profile_version int not null default 1,   -- bumped on change; decision results store the version they used
  updated_at timestamptz not null default now()
);

create table consents (
  id bigserial primary key,
  user_id uuid not null references users(id) on delete cascade,
  type text not null check (type in ('marketing','whatsapp','sensitive_data','terms')),
  granted boolean not null,
  granted_at timestamptz not null default now(),
  revoked_at timestamptz
);
create index consents_user_idx on consents(user_id, type);

-- Plans and entitlements (data, not code branches)
create table features (
  key text primary key,
  description text
);

create table plans (
  id serial primary key,
  code text not null unique,
  name text not null,
  description text,
  price_cents int,              -- null until pricing is decided; checkout must refuse null prices
  currency char(3) not null default 'EUR',
  billing_interval text not null default 'none' check (billing_interval in ('none','monthly','annual')),
  active boolean not null default true
);

create table plan_features (
  plan_id int not null references plans(id) on delete cascade,
  feature_key text not null references features(key),
  primary key (plan_id, feature_key)
);

-- No row for a limit key means unlimited on that plan.
create table plan_limits (
  plan_id int not null references plans(id) on delete cascade,
  limit_key text not null,
  amount int not null check (amount >= 0),
  period text not null check (period in ('day','week','month','lifetime')),
  primary key (plan_id, limit_key)
);

create table subscriptions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references users(id) on delete cascade,
  plan_id int not null references plans(id),
  status text not null check (status in ('active','trialing','past_due','cancelled','expired','paused','payment_failed')),
  provider text,
  provider_customer_id text,
  provider_subscription_id text,
  started_at timestamptz not null default now(),
  current_period_start timestamptz,
  current_period_end timestamptz,
  cancel_at_period_end boolean not null default false,
  cancelled_at timestamptz,
  is_trial boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index subscriptions_user_idx on subscriptions(user_id, status);
create unique index subscriptions_provider_uq on subscriptions(provider, provider_subscription_id)
  where provider_subscription_id is not null;

create table usage_counters (
  user_id uuid not null references users(id) on delete cascade,
  limit_key text not null,
  period_start date not null,
  used int not null default 0,
  primary key (user_id, limit_key, period_start)
);

create table webhook_events (
  id bigserial primary key,
  provider text not null,
  provider_event_id text not null,
  type text not null,
  payload jsonb not null,
  received_at timestamptz not null default now(),
  processed_at timestamptz,
  unique (provider, provider_event_id)   -- idempotency: the same event is never stored twice
);

-- Background work: decision, ingest, verify, notify, digest, export
create table jobs (
  id bigserial primary key,
  queue text not null check (queue in ('decision','ingest','verify','notify','digest','export')),
  type text not null,
  payload jsonb not null default '{}',
  status text not null default 'queued' check (status in ('queued','running','done','failed')),
  attempts int not null default 0,
  max_attempts int not null default 5,
  run_at timestamptz not null default now(),
  locked_at timestamptz,
  last_error text,
  created_at timestamptz not null default now()
);
create index jobs_ready_idx on jobs (queue, run_at) where status = 'queued';

create table audit_log (
  id bigserial primary key,
  actor_id uuid references users(id),
  entity text not null,
  entity_id text not null,
  change jsonb not null,
  at timestamptz not null default now()
);
create index audit_entity_idx on audit_log(entity, entity_id);

-- Versioned, tunable engine settings (weights, thresholds)
create table matching_config (
  key text not null,
  version int not null,
  value jsonb not null,
  active boolean not null default false,
  updated_by uuid references users(id),
  created_at timestamptz not null default now(),
  primary key (key, version)
);
create unique index matching_config_active_uq on matching_config(key) where active;

create table app_flags (
  key text primary key,
  value jsonb not null
);
