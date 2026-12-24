insert into jobs (queue, type, payload)
select 'decision', 'recompute_user', jsonb_build_object('userId', u.id)
  from users u join user_profiles p on p.user_id = u.id
 where u.deleted_at is null;
