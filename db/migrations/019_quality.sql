alter table decision_results add column excluded_reason text;
alter table decision_results add column cost_basis text check (cost_basis in ('tuition_only','full'));
