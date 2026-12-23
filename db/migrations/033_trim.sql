create temporary table dropped on commit drop as
select s.opportunity_id as id from ingestion_staging s
 where s.external_ref like 'scorecard:%' and split_part(s.external_ref, ':', 4) not in ('5','6')
   and s.opportunity_id is not null
   and not exists (select 1 from saved_opportunities v where v.opportunity_id = s.opportunity_id)
   and not exists (select 1 from applications a where a.opportunity_id = s.opportunity_id);

delete from ingestion_staging
 where external_ref like 'scorecard:%' and split_part(external_ref, ':', 4) not in ('5','6')
   and (opportunity_id is null or opportunity_id in (select id from dropped));

create index if not exists staging_opp_idx on ingestion_staging(opportunity_id);

delete from jobs where type = 'recompute_opportunity' and status = 'queued' and (payload->>'opportunityId')::int in (select id from dropped);
delete from verification_records where entity_type = 'opportunity' and entity_id in (select id from dropped);
delete from opportunities where id in (select id from dropped);
