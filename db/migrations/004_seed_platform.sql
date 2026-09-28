-- Plans, features, limits, engine config.
insert into features (key, description) values
  ('FEATURE_BASIC_SEARCH','Search programs and scholarships'),
  ('FEATURE_ADVANCED_SEARCH','Advanced filters'),
  ('FEATURE_BASIC_MATCHING','Eligibility label and fit bands'),
  ('FEATURE_ADVANCED_MATCHING','Fit scores, data confidence and evidence detail'),
  ('FEATURE_GPA_CALCULATOR','GPA and CGPA calculator'),
  ('FEATURE_GPA_CONVERSION','Basic indicative GPA conversion'),
  ('FEATURE_ADVANCED_GPA_CONVERSION','Institution-specific eligibility comparison'),
  ('FEATURE_SAVE_OPPORTUNITY','Save opportunities'),
  ('FEATURE_UNLIMITED_SAVED_OPPORTUNITIES','No cap on saved opportunities'),
  ('FEATURE_EMAIL_ALERTS','Email notifications'),
  ('FEATURE_WHATSAPP_ALERTS','WhatsApp notifications'),
  ('FEATURE_APPLICATION_TRACKER','Basic application tracker'),
  ('FEATURE_ADVANCED_APPLICATION_TRACKER','Per-requirement checklists and reminders'),
  ('FEATURE_AFFORDABILITY_ANALYSIS','Full cost and funding analysis'),
  ('FEATURE_ELIGIBILITY_ANALYSIS','Detailed per-requirement analysis'),
  ('FEATURE_APPLICATION_READINESS','Readiness score and next actions'),
  ('FEATURE_SEARCH_ALERTS','Search subscriptions'),
  ('FEATURE_OPPORTUNITY_COMPARISON','Compare opportunities side by side'),
  ('FEATURE_PATHWAYS','Alternative pathways'),
  ('FEATURE_AI_APPLICATION_ASSISTANT','AI application assistant (future, Pro)');

-- Prices are intentionally null until decided. Checkout must refuse a plan with no price.
insert into plans (code, name, description, price_cents, billing_interval) values
  ('free','Free','Core discovery and profile tools',0,'none'),
  ('premium_monthly','Premium (monthly)','Advanced personalized discovery',null,'monthly'),
  ('premium_annual','Premium (annual)','Advanced personalized discovery',null,'annual');

insert into plan_features (plan_id, feature_key)
select p.id, f from plans p, unnest(array[
  'FEATURE_BASIC_SEARCH','FEATURE_BASIC_MATCHING','FEATURE_GPA_CALCULATOR','FEATURE_GPA_CONVERSION',
  'FEATURE_SAVE_OPPORTUNITY','FEATURE_EMAIL_ALERTS','FEATURE_APPLICATION_TRACKER']) f
where p.code = 'free';

insert into plan_features (plan_id, feature_key)
select p.id, f.key from plans p, features f
where p.code in ('premium_monthly','premium_annual') and f.key <> 'FEATURE_AI_APPLICATION_ASSISTANT';

-- Free limits. Amounts are starting values, tunable without a deploy.
insert into plan_limits (plan_id, limit_key, amount, period)
select id, 'recommendations', 5, 'week' from plans where code = 'free';
insert into plan_limits (plan_id, limit_key, amount, period)
select id, 'saved_opportunities', 10, 'lifetime' from plans where code = 'free';

insert into matching_config (key, version, value, active) values
  ('weights', 1, '{"academic":30,"course":25,"geographic":15,"financial":15,"funding":10,"language":5}', true),
  ('thresholds', 1, '{"fit_high":75,"fit_medium":50,"indicative_gpa_margin":0.05,"deadline_urgency_days":14}', true);

-- When true, everyone gets Premium entitlements (private beta).
insert into app_flags (key, value) values ('beta_premium_free', 'false');
