-- Cached decision results. Recomputed asynchronously; the dashboard only ever reads this table.
create table decision_results (
  user_id uuid not null references users(id) on delete cascade,
  opportunity_id int not null references opportunities(id) on delete cascade,
  profile_version int not null,
  config_version int not null,
  eligibility text not null check (eligibility in ('Eligible','Potentially Eligible','Not Eligible','Unknown')),
  eligibility_detail jsonb not null,   -- per-requirement outcomes
  fit jsonb not null,                  -- {Academic:{score,band,confidence}, Financial:{...}, ...}
  evidence jsonb not null,             -- ordered reason objects for "why"/"why not"
  net_cost_eur numeric(10,2),
  rank_key numeric not null,
  computed_at timestamptz not null default now(),
  primary key (user_id, opportunity_id)
);
create index decision_rank_idx on decision_results(user_id, rank_key desc);
