insert into watch_pages (url, kind, country_iso2, source_type, path_filter)
select 'https://www.qualifax.ie/courses?f%5B0%5D=course_type%3A31&page=' || n, 'index', 'IE', 'government', '/course/'
  from generate_series(0, 29) n
on conflict (url) do nothing;
