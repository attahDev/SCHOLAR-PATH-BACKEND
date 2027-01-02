create table page_texts (
  opportunity_id bigint primary key references opportunities(id) on delete cascade,
  url text not null,
  body bytea,
  hash text,
  summary jsonb,
  fetched_at timestamptz not null,
  error text
);

create table crawl_texts (
  url text primary key,
  body bytea not null,
  fetched_at timestamptz not null
);
