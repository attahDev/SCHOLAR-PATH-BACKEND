-- Student profile: education, GPA, language, research, documents, preferences.
create table education_records (
  id serial primary key,
  user_id uuid not null references users(id) on delete cascade,
  institution_name text not null,
  institution_country_id int references countries(id),
  degree_level text not null check (degree_level in ('secondary','bachelor','master','phd','other')),
  degree_title text,
  field_id int references fields(id),
  specialization text,
  start_year int check (start_year between 1950 and 2100),
  end_year int check (end_year between 1950 and 2100),
  status text not null default 'completed' check (status in ('completed','enrolled')),
  study_language text,
  created_at timestamptz not null default now()
);
create index education_user_idx on education_records(user_id);

-- Append-only: editing a GPA inserts a new row rather than overwriting history.
create table gpa_records (
  id serial primary key,
  education_id int not null references education_records(id) on delete cascade,
  value numeric(6,3) not null check (value >= 0),
  scale numeric(6,3) not null check (scale > 0),
  classification text,
  source text not null check (source in ('entered','calculated')),
  superseded_by int references gpa_records(id),
  created_at timestamptz not null default now(),
  check (value <= scale)
);
create index gpa_education_idx on gpa_records(education_id, created_at desc);

create table gpa_conversions (
  id serial primary key,
  gpa_record_id int not null references gpa_records(id) on delete cascade,
  target_system_id int not null references grading_systems(id),
  converted_value numeric(6,3) not null,
  method text not null check (method in ('official','institution','indicative')),
  conversion_rule_id int references conversion_rules(id),
  computed_at timestamptz not null default now()
);

create table courses (
  id serial primary key,
  education_id int not null references education_records(id) on delete cascade,
  name text not null,
  code text,
  credits numeric(5,2) not null check (credits > 0),
  grade text not null,
  grade_point numeric(4,2) not null check (grade_point >= 0),
  subject_id int references subject_taxonomy(id),   -- maps the course to the taxonomy for prerequisite coverage
  semester text,
  session text
);
create index courses_education_idx on courses(education_id);

create table language_tests (
  id serial primary key,
  user_id uuid not null references users(id) on delete cascade,
  type text not null check (type in ('ielts','toefl','pte','cambridge','duolingo','other')),
  overall numeric(5,2),
  listening numeric(5,2), reading numeric(5,2), writing numeric(5,2), speaking numeric(5,2),
  test_date date,
  expires_at date,
  created_at timestamptz not null default now()
);
create index language_tests_user_idx on language_tests(user_id);

create table english_medium_claims (
  education_id int primary key references education_records(id) on delete cascade,
  claimed boolean not null default false,
  evidence_document_id int    -- fk added after documents table exists
);

create table research_profile (
  user_id uuid primary key references users(id) on delete cascade,
  interests text,
  has_proposal boolean not null default false,
  supervisor_interests text
);
create table publications (
  id serial primary key, user_id uuid not null references users(id) on delete cascade,
  title text not null, venue text, year int, url text
);
create table projects (
  id serial primary key, user_id uuid not null references users(id) on delete cascade,
  title text not null, description text, url text
);

create table documents (
  id serial primary key,
  user_id uuid not null references users(id) on delete cascade,
  type text not null check (type in ('passport','degree_certificate','transcript','cv','english_certificate',
    'recommendation_letter','sop','motivation_letter','research_proposal','portfolio','other')),
  storage_ref text,
  status text not null default 'missing' check (status in ('uploaded','missing','expired')),
  uploaded_at timestamptz,
  expires_at timestamptz
);
create unique index documents_user_type_uq on documents(user_id, type);
alter table english_medium_claims add constraint emc_doc_fk foreign key (evidence_document_id) references documents(id);

create table preferences (
  user_id uuid primary key references users(id) on delete cascade,
  target_degree_level text check (target_degree_level in ('bachelor','master','phd','research','other')),
  study_mode text check (study_mode in ('full_time','part_time','either')),
  delivery_pref text check (delivery_pref in ('on_campus','online','either')),
  funding_pref text not null default 'no_preference'
    check (funding_pref in ('full_only','full_pref','partial_ok','waiver_ok','self','no_preference')),
  max_tuition_eur numeric(10,2),
  max_annual_total_eur numeric(10,2),
  available_funds_eur numeric(10,2),
  monthly_living_budget_eur numeric(10,2),
  anywhere boolean not null default false,
  career_interests text
);

create table pref_fields (
  user_id uuid not null references users(id) on delete cascade,
  field_id int not null references fields(id),
  role text not null check (role in ('primary','related','excluded')),
  primary key (user_id, field_id)
);

create table pref_locations (
  user_id uuid not null references users(id) on delete cascade,
  country_id int not null references countries(id),
  role text not null check (role in ('preferred','acceptable','excluded')),
  primary key (user_id, country_id)
);
