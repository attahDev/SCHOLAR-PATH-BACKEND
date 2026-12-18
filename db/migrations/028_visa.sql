create table visa_rules (
  id serial primary key,
  country_id int not null references countries(id),
  slug text not null,
  title text not null,
  summary text,
  source_url text not null,
  verification text not null default 'needs_verification' check (verification in ('verified','needs_verification')),
  verified_at timestamptz,
  active boolean not null default true,
  created_at timestamptz not null default now(),
  unique (country_id, slug)
);

create table visa_items (
  id serial primary key,
  rule_id int not null references visa_rules(id) on delete cascade,
  kind text not null check (kind in ('funds','fee','document','step','insurance','note')),
  label text not null,
  route text,
  amount numeric(12,2) check (amount >= 0),
  currency char(3),
  period text check (period in ('month','year','once')),
  min_age int,
  max_age int,
  nationality_iso2 text[],
  degree_iso2 text[],
  source_url text not null,
  sort int not null default 0
);
create index visa_items_rule_idx on visa_items(rule_id, sort);

create table visa_offices (
  id serial primary key,
  country_id int not null references countries(id),
  origin_iso2 char(2) not null,
  name text not null,
  city text,
  address text,
  website text,
  covers text,
  source_url text not null,
  sort int not null default 0
);
create index visa_offices_idx on visa_offices(country_id, origin_iso2);

insert into visa_rules (country_id, slug, title, summary, source_url)
select c.id, v.slug, v.title, v.summary, v.url
from (values
  ('DE','student','Student visa (national visa D, then residence permit)','Apply at the German mission for your place of residence before travelling. After arrival a residence permit is applied for in Germany.','https://riga.diplo.de/lv-de/service/05-visa-und-einreise/2760140-2760140'),
  ('AT','student','Residence permit for students (Aufenthaltsbewilligung Student)','Apply at the Austrian mission for your place of residence before travelling. The amount of money you must show depends on your age.','https://boku.ac.at/news/newsitem/88926'),
  ('RO','student','Long-stay study visa (D/SD) and residence permit','Apply at the Romanian mission after you have a letter of acceptance for studies. After arrival, a temporary residence permit is needed for stays over 90 days.','https://home-affairs.ec.europa.eu/policies/migration-and-asylum/eu-immigration-portal/student-romania_en')
) v(iso2,slug,title,summary,url)
join countries c on c.iso2 = v.iso2;

insert into visa_items (rule_id, kind, label, route, amount, currency, period, min_age, max_age, source_url, sort)
select r.id, v.kind, v.label, v.route, v.amount, v.currency, v.period, v.min_age, v.max_age, v.url, v.sort
from (values
  ('DE','funds','Proof of funds for students and PhD students, normally a blocked account (Sperrkonto), a scholarship or a formal obligation letter from a sponsor in Germany','student',992.00,'EUR','month',null::int,null::int,'https://riga.diplo.de/lv-de/service/05-visa-und-einreise/2760140-2760140',1),
  ('DE','funds','Proof of funds for people still seeking a study place','applicant',1091.00,'EUR','month',null,null,'https://riga.diplo.de/lv-de/service/05-visa-und-einreise/2760140-2760140',2),
  ('DE','fee','National visa application fee, paid in naira at the mission and not refunded if refused',null,75.00,'EUR','once',null,null,'https://nigeria.diplo.de/ng-en/-/2566464',3),
  ('AT','funds','Proof of funds for students under 24, shown for 12 months in advance',null,722.58,'EUR','month',null,24,'https://boku.ac.at/news/newsitem/88926',1),
  ('AT','funds','Proof of funds for students aged 24 and over, shown for 12 months in advance',null,1308.39,'EUR','month',24,null,'https://boku.ac.at/news/newsitem/88926',2),
  ('AT','note','Extra funds must be shown if monthly rent is above this amount',null,386.43,'EUR','month',null,null,'https://www.akbild.ac.at/en/resolveuid/fa50dab1d8aa86da3d491402ac338919',3),
  ('AT','fee','Residence permit application fee',null,218.00,'EUR','once',null,null,'https://www.akbild.ac.at/en/resolveuid/fa50dab1d8aa86da3d491402ac338919',4),
  ('AT','insurance','Student health insurance with the national health insurance carrier',null,78.84,'EUR','month',null,null,'https://www.akbild.ac.at/en/resolveuid/fa50dab1d8aa86da3d491402ac338919',5),
  ('RO','document','Letter of acceptance for studies from the Ministry of Education',null,null,null,null,null,null,'https://home-affairs.ec.europa.eu/policies/migration-and-asylum/eu-immigration-portal/student-romania_en',1),
  ('RO','document','Proof that tuition fees for at least one year are paid',null,null,null,null,null,null,'https://home-affairs.ec.europa.eu/policies/migration-and-asylum/eu-immigration-portal/student-romania_en',2),
  ('RO','step','Apply for a temporary residence permit after arrival if you will study for more than 90 days',null,null,null,null,null,null,'https://home-affairs.ec.europa.eu/policies/migration-and-asylum/eu-immigration-portal/student-romania_en',3),
  ('RO','note','No fixed proof-of-funds amount is confirmed from an official source yet, so ask the embassy before you apply',null,null,null,null,null,null,'https://home-affairs.ec.europa.eu/policies/migration-and-asylum/eu-immigration-portal/student-romania_en',4)
) v(iso2,kind,label,route,amount,currency,period,min_age,max_age,url,sort)
join countries c on c.iso2 = v.iso2
join visa_rules r on r.country_id = c.id and r.slug = 'student';

insert into visa_offices (country_id, origin_iso2, name, city, address, website, covers, source_url, sort)
select c.id, 'NG', v.name, v.city, v.addr, v.web, v.covers, v.url, v.sort
from (values
  ('DE','German Consulate General Lagos','Lagos',null,'https://nigeria.diplo.de/ng-en/2748634-2748634','Usually handles visa applications from Abia, Akwa Ibom, Anambra, Bayelsa, Cross River, Delta, Ebonyi, Edo, Ekiti, Enugu, Imo, Lagos, Ogun, Ondo, Osun, Oyo and Rivers','https://nigeria.diplo.de/ng-en/2748634-2748634',1),
  ('DE','German Embassy Abuja','Abuja','9 Lake Maracaibo Close, off Amazon Street, Maitama','https://nigeria.diplo.de/ng-en/vertretungen/botschaft','Handles national visas only in limited cases for residents of its district, so check the mission page first','https://nigeria.diplo.de/ng-en/-/2566464',2),
  ('AT','Embassy of Austria Abuja','Abuja','Plot 9 Usuma Street, Maitama','http://www.aussenministerium.at/abuja',null,'https://consular-protection.ec.europa.eu/representation-offices/austria-representation-nigeria-ng_lt',1),
  ('RO','Embassy of Romania Abuja','Abuja','76 Nelson Mandela Street, Plot 498, Asokoro','http://abuja.mae.ro',null,'https://consular-protection.ec.europa.eu/representation-offices/romania-ro-representation-nigeria-ng_en',1)
) v(iso2,name,city,addr,web,covers,url,sort)
join countries c on c.iso2 = v.iso2;
