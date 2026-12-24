insert into watch_pages (url, kind, country_iso2, source_type, path_filter)
select u, 'index', 'EE', 'government', '@out'
  from unnest(array[
    'https://studyinestonia.ee/study/programmes/bachelors-programmes',
    'https://studyinestonia.ee/study/programmes/masters-programmes',
    'https://studyinestonia.ee/study/programmes/doctoral-programmes']) u
on conflict (url) do nothing;
insert into watch_pages (url, kind, country_iso2, source_type, path_filter)
select 'https://www.studyinflanders.be/programmes' || case when n = 1 then '' else '/p' || n end, 'index', 'BE', 'government', '@out'
  from generate_series(1, 29) n
on conflict (url) do nothing;
