alter table preferences add column if not exists work_years numeric(4,1) check (work_years between 0 and 60);
alter table preferences add column if not exists start_by date;
alter table preferences add column if not exists english_test_on date;

insert into jobs (queue, type, payload)
select 'decision', 'recompute_user', jsonb_build_object('userId', u.id)
  from users u join user_profiles p on p.user_id = u.id
 where u.deleted_at is null;
