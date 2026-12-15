alter table decision_results add column net_cost_min_eur numeric(10,2);
alter table decision_results drop constraint decision_results_cost_basis_check;
alter table decision_results add constraint decision_results_cost_basis_check check (cost_basis in ('tuition_only','estimated','full'));
