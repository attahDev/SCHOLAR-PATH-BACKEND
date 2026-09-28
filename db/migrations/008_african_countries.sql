-- All African countries, so nationality rules ("open to Ghana, Kenya...") and student citizenship can reference them.
-- Only Nigeria is a launch origin; the rest are reference data, not study destinations.
insert into countries (iso2, name, region_id, launch_origin, launch_destination)
select v.iso2, v.name, r.id, false, false
from (values
  ('DZ','Algeria'),('AO','Angola'),('BJ','Benin'),('BW','Botswana'),('BF','Burkina Faso'),('BI','Burundi'),
  ('CV','Cabo Verde'),('CM','Cameroon'),('CF','Central African Republic'),('TD','Chad'),('KM','Comoros'),
  ('CG','Congo'),('CD','Democratic Republic of the Congo'),('CI','Cote d''Ivoire'),('DJ','Djibouti'),('EG','Egypt'),
  ('GQ','Equatorial Guinea'),('ER','Eritrea'),('SZ','Eswatini'),('ET','Ethiopia'),('GA','Gabon'),('GM','Gambia'),
  ('GH','Ghana'),('GN','Guinea'),('GW','Guinea-Bissau'),('KE','Kenya'),('LS','Lesotho'),('LR','Liberia'),
  ('LY','Libya'),('MG','Madagascar'),('MW','Malawi'),('ML','Mali'),('MR','Mauritania'),('MU','Mauritius'),
  ('MA','Morocco'),('MZ','Mozambique'),('NA','Namibia'),('NE','Niger'),('RW','Rwanda'),('ST','Sao Tome and Principe'),
  ('SN','Senegal'),('SC','Seychelles'),('SL','Sierra Leone'),('SO','Somalia'),('ZA','South Africa'),('SS','South Sudan'),
  ('SD','Sudan'),('TZ','Tanzania'),('TG','Togo'),('TN','Tunisia'),('UG','Uganda'),('ZM','Zambia'),('ZW','Zimbabwe')
) v(iso2, name)
cross join (select id from regions where code = 'africa') r
on conflict (iso2) do nothing;
