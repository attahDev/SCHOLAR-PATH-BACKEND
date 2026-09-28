-- Reference data: geography, academic taxonomy, grading systems.
create table regions (
  id serial primary key,
  code text not null unique,
  name text not null
);

create table countries (
  id serial primary key,
  iso2 char(2) not null unique,
  name text not null,
  region_id int not null references regions(id),
  launch_origin boolean not null default false,
  launch_destination boolean not null default false,
  -- Left null until sourced from an official page. Never guessed.
  official_immigration_url text,
  avg_living_cost_eur numeric(10,2),
  living_cost_verified_at timestamptz
);

create table fields (
  id serial primary key,
  slug text not null unique,
  name text not null,
  parent_id int references fields(id),
  level smallint not null default 1
);
create index fields_parent_idx on fields(parent_id);

-- Symmetric by convention: store each pair once with field_a < field_b.
create table field_relations (
  field_a int not null references fields(id),
  field_b int not null references fields(id),
  weight numeric(3,2) not null check (weight >= 0 and weight <= 1),
  reason text,
  reviewed boolean not null default false,  -- judgement values until an academic reviews them
  primary key (field_a, field_b),
  check (field_a < field_b)
);

create table subject_taxonomy (
  id serial primary key,
  slug text not null unique,
  name text not null,
  parent_id int references subject_taxonomy(id)
);

create table grading_systems (
  id serial primary key,
  code text not null unique,
  country_id int references countries(id),
  name text not null,
  scale_type text not null check (scale_type in ('numeric','letter','percentage')),
  scale_min numeric,
  scale_max numeric,
  pass_mark numeric,
  higher_is_better boolean not null default true,  -- Germany's 1.0 is the best grade
  classification_bands jsonb,                       -- null means unknown, not "none"
  verification_status text not null default 'needs_verification'
    check (verification_status in ('verified','needs_verification','conflicting','expired')),
  note text
);

create table conversion_rules (
  id serial primary key,
  code text not null unique,
  from_system_id int references grading_systems(id),
  to_system_id int references grading_systems(id),
  method text not null check (method in ('official','institution','indicative')),
  rule jsonb not null,
  authority text,
  source_url text,
  verification_status text not null default 'needs_verification'
    check (verification_status in ('verified','needs_verification','conflicting','expired'))
);
