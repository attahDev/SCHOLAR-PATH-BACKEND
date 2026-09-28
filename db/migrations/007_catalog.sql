-- Opportunity catalog: universities, sources, opportunities, requirements, deadlines,
-- field-level verification, conflicts, cost estimates, ingestion staging.
create table universities (
  id serial primary key,
  slug text not null unique,
  name text not null,
  country_id int not null references countries(id),
  city text,
  website text,
  admissions_url text,
  accreditation_notes text,
  created_at timestamptz not null default now()
);

create table providers (
  id serial primary key,
  name text not null,
  provider_type text not null check (provider_type in ('government','university','foundation','company','other')),
  country_id int references countries(id),
  website text,
  unique (name, country_id)
);

-- tier: 1 university site, 2 government, 3 scholarship organization, 4 admissions portal, 5 intl student portal, 6 third party
create table sources (
  id serial primary key,
  url text not null unique,
  source_type text not null check (source_type in ('university','government','scholarship_org','admissions_portal','intl_student_portal','third_party')),
  tier smallint not null check (tier between 1 and 6),
  domain text not null,
  first_seen_at timestamptz not null default now(),
  last_checked_at timestamptz,
  status text not null default 'live' check (status in ('live','broken','moved'))
);

create table opportunities (
  id serial primary key,
  type text not null check (type in ('program','scholarship')),
  title text not null,
  university_id int references universities(id),
  provider_id int references providers(id),
  country_id int not null references countries(id),
  field_id int not null references fields(id),
  degree_level text not null check (degree_level in ('bachelor','master','phd','research','short_course','other')),
  description text,
  status text not null default 'draft' check (status in ('draft','active','expired','archived')),
  trust_tier text not null default 'unverified' check (trust_tier in ('official','verified_third_party','unverified')),
  sponsored boolean not null default false,
  sponsor_label text,
  source_id int not null references sources(id),
  application_url text,
  discovered_at timestamptz not null default now(),
  verified_at timestamptz,
  verification_status text not null default 'needs_verification'
    check (verification_status in ('verified','needs_verification','expired','conflicting')),
  confidence numeric(3,2),
  dedupe_key text not null,
  created_by uuid references users(id),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  check (type = 'scholarship' or university_id is not null),
  check (university_id is not null or provider_id is not null),
  check (not sponsored or sponsor_label is not null)   -- sponsored items must always carry a visible label
);
create unique index opportunities_dedupe_uq on opportunities(dedupe_key) where status <> 'archived';
create index opportunities_browse_idx on opportunities(status, country_id, degree_level, field_id);

create table program_details (
  opportunity_id int primary key references opportunities(id) on delete cascade,
  duration_months int check (duration_months > 0),
  tuition_amount numeric(12,2) check (tuition_amount >= 0),      -- null = not provided
  tuition_currency char(3),
  tuition_period text check (tuition_period in ('year','semester','total')),
  language_of_instruction text,
  delivery text check (delivery in ('on_campus','online','hybrid')),
  study_mode text check (study_mode in ('full_time','part_time','either')),
  check (tuition_amount is null or (tuition_currency is not null and tuition_period is not null))
);

create table scholarship_details (
  opportunity_id int primary key references opportunities(id) on delete cascade,
  funding_type text not null check (funding_type in ('full','partial','waiver','stipend','assistantship')),
  amount numeric(12,2) check (amount >= 0),
  currency char(3),
  amount_period text check (amount_period in ('year','month','total')),
  covers_tuition boolean,        -- null = not provided, not "no"
  covers_living boolean,
  covers_accommodation boolean,
  covers_travel boolean,
  covers_insurance boolean,
  check (amount is null or (currency is not null and amount_period is not null))
);

create table program_scholarships (
  program_id int not null references opportunities(id) on delete cascade,
  scholarship_id int not null references opportunities(id) on delete cascade,
  combinable text not null default 'unknown' check (combinable in ('yes','no','unknown')),
  primary key (program_id, scholarship_id)
);

create table requirements (
  id serial primary key,
  opportunity_id int not null references opportunities(id) on delete cascade,
  kind text not null check (kind in (
    'min_gpa','min_classification','eligible_degree_fields','eligible_nationalities','ielts_min','toefl_min',
    'english_medium_accepted','min_work_years','required_document','prerequisite_subjects',
    'research_experience','min_degree_level','application_component')),
  operator text not null check (operator in ('>=','<=','=','in','not_in','has')),
  value jsonb not null,
  strictness text not null default 'hard' check (strictness in ('hard','soft','preferred')),
  original_text text,           -- what the source actually said, so admins can catch extraction errors
  source_id int references sources(id),
  created_at timestamptz not null default now()
);
create index requirements_opp_idx on requirements(opportunity_id);

create table deadlines (
  id serial primary key,
  opportunity_id int not null references opportunities(id) on delete cascade,
  type text not null check (type in ('admission','scholarship','early','final')),
  opens_on date,
  closes_on date,
  intake text,
  round smallint,
  rolling boolean not null default false,
  note text,
  check (opens_on is null or closes_on is null or opens_on <= closes_on)
);
create index deadlines_opp_idx on deadlines(opportunity_id);
create index deadlines_close_idx on deadlines(closes_on);

create table cost_estimates (
  id serial primary key,
  country_id int not null references countries(id),
  city text,
  opportunity_id int references opportunities(id) on delete cascade,
  component text not null check (component in ('accommodation','food','insurance','transport','fees','other')),
  amount_eur numeric(10,2) not null check (amount_eur >= 0),
  source_id int references sources(id),
  verified_at timestamptz
);

-- Field-level verification. The newest record per field is the current state.
create table verification_records (
  id bigserial primary key,
  entity_type text not null check (entity_type in ('opportunity','requirement','deadline')),
  entity_id bigint not null,
  field_name text not null,
  value_snapshot jsonb,
  source_id int references sources(id),
  status text not null check (status in ('verified','needs_verification','expired','conflicting')),
  verified_by uuid references users(id),
  checked_at timestamptz not null default now(),
  note text
);
create index verification_lookup_idx on verification_records(entity_type, entity_id, field_name, checked_at desc);

create view current_verification as
select distinct on (entity_type, entity_id, field_name) *
from verification_records
order by entity_type, entity_id, field_name, checked_at desc, id desc;

create table field_conflicts (
  id serial primary key,
  entity_type text not null,
  entity_id bigint not null,
  field_name text not null,
  value_a jsonb, source_a int references sources(id),
  value_b jsonb, source_b int references sources(id),
  resolved_value jsonb,
  resolved_by uuid references users(id),
  resolved_at timestamptz
);

create table ingestion_staging (
  id serial primary key,
  origin text not null check (origin in ('manual','import','scraper')),
  source_url text not null,
  raw_payload jsonb,
  extracted jsonb not null,
  extraction_confidence numeric(3,2),
  validation_errors jsonb not null default '[]',
  status text not null default 'pending' check (status in ('pending','rejected','published')),
  reviewed_by uuid references users(id),
  reviewed_at timestamptz,
  review_note text,
  opportunity_id int references opportunities(id),
  created_at timestamptz not null default now()
);
create index staging_status_idx on ingestion_staging(status, created_at);
