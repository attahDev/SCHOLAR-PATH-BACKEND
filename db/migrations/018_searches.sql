create table saved_searches (
  id serial primary key,
  user_id uuid not null references users(id) on delete cascade,
  name text not null,
  filters jsonb not null,
  alerts boolean not null default true,
  created_at timestamptz not null default now()
);
create index saved_searches_user_idx on saved_searches(user_id, created_at desc);
insert into plan_limits (plan_id, limit_key, amount, period)
select id, 'saved_searches', 3, 'lifetime' from plans where code = 'free';
