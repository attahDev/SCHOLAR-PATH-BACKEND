insert into plan_limits (plan_id, limit_key, amount, period)
select id, 'ai_questions', 5, 'day' from plans where code = 'free';
insert into plan_limits (plan_id, limit_key, amount, period)
select id, 'ai_questions', 50, 'day' from plans where code in ('premium_monthly','premium_annual');
