alter table universities add column logo_url text;
alter table program_details
  add column ects int check (ects > 0),
  add column application_fee numeric(10,2) check (application_fee >= 0),
  add column application_fee_currency char(3),
  add column outline text;
