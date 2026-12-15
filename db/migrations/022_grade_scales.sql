create table grade_scales (
  id serial primary key,
  country_iso2 char(2),
  scale numeric(6,3) not null,
  name text not null,
  source text not null
);
create unique index grade_scales_country_uq on grade_scales(country_iso2, scale) where country_iso2 is not null;
create unique index grade_scales_default_uq on grade_scales(scale) where country_iso2 is null;

create table grade_scale_points (
  scale_id int not null references grade_scales(id) on delete cascade,
  value numeric(6,3) not null,
  uk_pct numeric(5,1) not null,
  primary key (scale_id, value)
);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  (null, 4, 'US-style 4.0 GPA', 'UK university equivalency tables: 3.5, 3.0 and 2.5 equal a first, 2:1 and 2:2 (Loughborough, Liverpool)') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.0,40),(2.5,50),(3.0,60),(3.5,70),(4.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  (null, 4.33, 'Canadian 4.33 GPA', 'Cardiff equivalency table: 3.5 out of 4.33 equals a 2:1. Other points are scaled from it') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.3,40),(2.8,50),(3.5,60),(4.0,70),(4.33,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  (null, 5, '5-point scale (Nigerian NUC class bands)', 'NUC class bands 4.50, 3.50, 2.40, 1.50 for first, 2:1, 2:2, third; Aberystwyth equivalency table agrees on first and 2:1') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(1.5,40),(2.4,50),(3.5,60),(4.5,70),(5.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('GH', 4, 'Ghana 4.0 GPA', 'Aberystwyth, Dundee and Surrey tables: first about 3.6, 2:1 about 3.0, 2:2 about 2.5') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.0,40),(2.5,50),(3.0,60),(3.6,70),(4.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('KE', 4, 'Kenya 4.0 GPA', 'Dundee and Edinburgh tables: first 3.6, 2:1 3.0, 2:2 about 2.0') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(1.5,40),(2.0,50),(3.0,60),(3.6,70),(4.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  (null, 20, '20-point scale (French style)', 'Westminster table: 16 to 20 is first class, 13 to 15.99 is 2:1. Lower points are scaled from it') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(8,40),(10,50),(13,60),(16,70),(20,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  (null, 100, 'Percentage', 'UK class boundaries of 70, 60, 50 and 40 percent (Edinburgh, Loughborough)') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(40,40),(50,50),(60,60),(70,70),(100,85)) v(a,b);
