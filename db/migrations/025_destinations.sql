update countries set launch_destination = true where iso2 in (
  'ZA','EG','GH','KE','RW','MA','TN','SN','UG','TZ','ET','NG','BW','MU','NA','ZM','DZ',
  'JP','KR','CN','SG','MY','IN','TW','HK','TH','ID','PH','VN','KZ','LK','PK','BD','NP','MN',
  'AE','QA','SA','TR','IL','JO','OM','KW','BH','LB',
  'US','CA','MX','CR','PA','JM','TT',
  'BR','AR','CL','CO','PE','UY','EC',
  'AU','NZ','FJ'
);
