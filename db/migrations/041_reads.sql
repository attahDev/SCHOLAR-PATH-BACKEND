create table detail_reads (
  user_id uuid not null references users(id) on delete cascade,
  day date not null,
  n int not null default 0,
  primary key (user_id, day)
);

update page_texts set body = null where summary is not null;
