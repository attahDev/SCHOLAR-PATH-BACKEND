with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('UG', 5, 'Uganda 5.0 CGPA', 'Loughborough, Sheffield, QMUL and Southampton tables: first 4.4, 2:1 about 3.8 to 4.0, 2:2 about 3.0. The national band for a 2:1 starts at 3.6') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.0,40),(3.0,50),(3.8,60),(4.4,70),(5.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('TZ', 5, 'Tanzania 5.0 CGPA', 'Aberystwyth table: 2:2 at 2.7, 2:1 at 3.6, first at 4.4') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.0,40),(2.7,50),(3.6,60),(4.4,70),(5.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('ZA', 100, 'South Africa percentage', 'Aberystwyth and SOAS tables: 60 percent is a 2:2, about 70 a 2:1 for an honours degree, 75 a first') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(50,40),(60,50),(70,60),(75,70),(100,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('IN', 10, 'India 10-point CGPA', 'Edinburgh, Warwick and Surrey tables. They differ by institution tier, so these are mid-tier values: first about 7.5, 2:1 about 6.8, 2:2 about 5.8') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(4.5,40),(5.8,50),(6.8,60),(7.5,70),(10,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('IN', 100, 'India percentage', 'Edinburgh, Warwick and Surrey tables. Mid-tier values: first about 68 percent, 2:1 about 58, 2:2 about 50') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(40,40),(50,50),(58,60),(68,70),(100,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('PK', 4, 'Pakistan 4.0 CGPA', 'Southampton and Aston tier tables, Edinburgh and Surrey. They differ by university tier, so these are mid-tier values: first about 3.3, 2:1 about 3.1, 2:2 about 2.9') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(2.0,40),(2.9,50),(3.1,60),(3.3,70),(4.0,85)) v(a,b);

with s as (insert into grade_scales (country_iso2, scale, name, source) values
  ('PK', 100, 'Pakistan percentage', 'Southampton tier tables, mid-tier values: first about 72 percent, 2:1 about 67, 2:2 about 62') returning id)
insert into grade_scale_points select s.id, v.a, v.b from s, (values (0,0),(48,40),(62,50),(67,60),(72,70),(100,85)) v(a,b);
