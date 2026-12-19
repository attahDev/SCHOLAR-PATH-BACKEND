-- Imported records carry a stable reference so a monthly re-import never duplicates them.
alter table ingestion_staging add column if not exists external_ref text;
create unique index if not exists ingestion_staging_external_ref on ingestion_staging (external_ref) where external_ref is not null;
