-- Seed reference data for the launch corridor (Nigeria -> Europe).
-- Values marked needs_verification / reviewed=false are working assumptions to be confirmed.
insert into regions (code, name) values
  ('europe','Europe'),('africa','Africa'),('north-america','North America'),('asia','Asia'),('oceania','Oceania');

insert into countries (iso2, name, region_id, launch_origin, launch_destination)
select v.iso2, v.name, r.id, v.origin, v.dest
from (values
  ('NG','Nigeria','africa',true,false),
  ('DE','Germany','europe',false,true),
  ('NL','Netherlands','europe',false,true),
  ('SE','Sweden','europe',false,true),
  ('FI','Finland','europe',false,true),
  ('RO','Romania','europe',false,true),
  ('HU','Hungary','europe',false,false)
) v(iso2,name,region,origin,dest)
join regions r on r.code = v.region;

-- Fields: parents first, then children
insert into fields (slug, name, level) values
  ('computer-science','Computer Science',1),
  ('agriculture','Agriculture',1),
  ('business','Business',1),
  ('mathematics-statistics','Mathematics and Statistics',1);

insert into fields (slug, name, parent_id, level)
select v.slug, v.name, p.id, 2
from (values
  ('artificial-intelligence','Artificial Intelligence','computer-science'),
  ('machine-learning','Machine Learning','computer-science'),
  ('data-science','Data Science','computer-science'),
  ('software-engineering','Software Engineering','computer-science'),
  ('cybersecurity','Cybersecurity','computer-science'),
  ('information-systems','Information Systems','computer-science'),
  ('computer-engineering','Computer Engineering','computer-science'),
  ('computational-science','Computational Science','computer-science'),
  ('agricultural-science','Agricultural Science','agriculture'),
  ('agricultural-engineering','Agricultural Engineering','agriculture'),
  ('agribusiness','Agribusiness','agriculture'),
  ('food-science','Food Science','agriculture'),
  ('environmental-science','Environmental Science','agriculture'),
  ('plant-science','Plant Science','agriculture'),
  ('animal-science','Animal Science','agriculture'),
  ('business-analytics','Business Analytics','business'),
  ('economics','Economics','business'),
  ('statistics','Statistics','mathematics-statistics')
) v(slug,name,parent) join fields p on p.slug = v.parent;

-- Explicit relations (judgement weights, unreviewed)
insert into field_relations (field_a, field_b, weight, reason)
select least(a.id,b.id), greatest(a.id,b.id), v.w, v.reason
from (values
  ('artificial-intelligence','machine-learning',0.90,'ML is the core method of AI'),
  ('artificial-intelligence','data-science',0.85,'Shared methods and prerequisites'),
  ('artificial-intelligence','computer-science',0.90,'AI is a computer science specialization'),
  ('machine-learning','data-science',0.90,'Shared methods and tooling'),
  ('machine-learning','computer-science',0.85,'ML is a computer science specialization'),
  ('data-science','computer-science',0.80,'Data science builds on CS foundations'),
  ('data-science','statistics',0.80,'Statistical foundations'),
  ('data-science','business-analytics',0.70,'Applied analytics overlap'),
  ('data-science','computational-science',0.75,'Computational methods overlap'),
  ('artificial-intelligence','computational-science',0.65,'Computational methods overlap'),
  ('computer-science','software-engineering',0.90,'Core CS practice'),
  ('computer-science','cybersecurity',0.80,'Security is a CS specialization'),
  ('computer-science','information-systems',0.75,'Related computing discipline'),
  ('computer-science','computer-engineering',0.90,'Shared curriculum core'),
  ('computer-science','computational-science',0.75,'Shared computing base'),
  ('computer-engineering','software-engineering',0.80,'Shared programming and systems content'),
  ('computer-engineering','artificial-intelligence',0.75,'Common progression route'),
  ('computer-engineering','machine-learning',0.75,'Common progression route'),
  ('computer-engineering','data-science',0.65,'Progression with added statistics'),
  ('software-engineering','artificial-intelligence',0.60,'Engineering base with ML gap'),
  ('software-engineering','cybersecurity',0.65,'Shared engineering practice'),
  ('statistics','machine-learning',0.70,'Statistical learning overlap'),
  ('statistics','business-analytics',0.65,'Applied statistics'),
  ('statistics','artificial-intelligence',0.55,'Partial overlap'),
  ('agricultural-science','plant-science',0.90,'Direct subfield'),
  ('agricultural-science','animal-science',0.85,'Direct subfield'),
  ('agricultural-science','agribusiness',0.70,'Applied economics of agriculture'),
  ('agricultural-science','food-science',0.65,'Adjacent'),
  ('agricultural-science','environmental-science',0.60,'Adjacent'),
  ('agricultural-engineering','agricultural-science',0.80,'Applied engineering of agriculture'),
  ('agricultural-engineering','environmental-science',0.55,'Adjacent'),
  ('food-science','plant-science',0.50,'Adjacent'),
  ('agribusiness','economics',0.50,'Economics overlap')
) v(a,b,w,reason)
join fields a on a.slug = v.a join fields b on b.slug = v.b;

-- Default parent/child relation where none was set explicitly
insert into field_relations (field_a, field_b, weight, reason)
select least(f.id,f.parent_id), greatest(f.id,f.parent_id), 0.75, 'Child of parent field'
from fields f where f.parent_id is not null
on conflict do nothing;

insert into subject_taxonomy (slug, name) values ('mathematics','Mathematics'),('computing','Computing');
insert into subject_taxonomy (slug, name, parent_id)
select v.slug, v.name, p.id from (values
  ('calculus','Calculus','mathematics'),
  ('linear_algebra','Linear Algebra','mathematics'),
  ('discrete_math','Discrete Mathematics','mathematics'),
  ('probability','Probability','mathematics'),
  ('statistics','Statistics','mathematics'),
  ('programming','Programming','computing'),
  ('data_structures','Data Structures','computing'),
  ('algorithms','Algorithms','computing'),
  ('databases','Databases','computing'),
  ('operating_systems','Operating Systems','computing'),
  ('networks','Computer Networks','computing'),
  ('machine_learning','Machine Learning','computing')
) v(slug,name,parent) join subject_taxonomy p on p.slug = v.parent;

-- Grading systems. Bands stay null where we are not sure; null means unknown.
insert into grading_systems (code, country_id, name, scale_type, scale_min, scale_max, pass_mark, higher_is_better, classification_bands, note)
select v.code, c.id, v.name, v.st, v.mn, v.mx, v.pm, v.hib, v.bands::jsonb, v.note
from (values
  ('ng-5','NG','Nigeria 5-point','numeric',0,5,1.0,true,
    '[{"label":"First Class","min":4.50,"max":5.00},{"label":"Second Class Upper","min":3.50,"max":4.49},{"label":"Second Class Lower","min":2.40,"max":3.49},{"label":"Third Class","min":1.50,"max":2.39},{"label":"Pass","min":1.00,"max":1.49}]',
    'Common band cut-offs. Institutions can differ, so confirm against the transcript or university grading policy.'),
  ('ng-4','NG','Nigeria 4-point','numeric',0,4,1.0,true,null,'Bands not seeded: cut-offs vary by institution.'),
  ('de-1-5','DE','Germany 1.0-5.0','numeric',1,5,4.0,false,
    '[{"label":"sehr gut","min":1.0,"max":1.5},{"label":"gut","min":1.6,"max":2.5},{"label":"befriedigend","min":2.6,"max":3.5},{"label":"ausreichend","min":3.6,"max":4.0}]',
    'Lower is better. 4.0 is the lowest passing grade.'),
  ('nl-10','NL','Netherlands 1-10','numeric',1,10,5.5,true,null,'Pass mark commonly 5.5; confirm per institution.'),
  ('se-af','SE','Sweden A-F','letter',null,null,null,true,'{"letters":["A","B","C","D","E","F"],"fail":["F"]}','Letter scale; F is a fail.'),
  ('fi-0-5','FI','Finland 0-5','numeric',0,5,1,true,null,'Confirm per institution.'),
  ('ro-10','RO','Romania 1-10','numeric',1,10,5,true,null,'Confirm per institution.'),
  ('generic-4',null,'Generic 4.0','numeric',0,4,null,true,null,null),
  ('generic-5',null,'Generic 5.0','numeric',0,5,null,true,null,null),
  ('generic-10',null,'Generic 10.0','numeric',0,10,null,true,null,null),
  ('generic-20',null,'Generic 20.0','numeric',0,20,null,true,null,null),
  ('generic-100',null,'Generic percentage','percentage',0,100,null,true,null,null)
) v(code,iso,name,st,mn,mx,pm,hib,bands,note)
left join countries c on c.iso2 = v.iso;

-- Conversion rules. None is official; the UI must label them indicative.
insert into conversion_rules (code, method, rule, authority, verification_status) values
  ('proportional','indicative','{"type":"linear","formula":"value / from_max * to_max","valid_when":"higher_is_better on both scales"}','Platform default','verified'),
  ('modified_bavarian','indicative','{"type":"formula","formula":"1 + 3 * (Nmax - Nd) / (Nmax - Nmin)","vars":{"Nmax":"best grade in source system","Nmin":"lowest passing grade in source system","Nd":"grade achieved"},"target":"de-1-5"}','Widely used German grade conversion formula; confirm the receiving institution accepts it','needs_verification');
update conversion_rules set to_system_id = (select id from grading_systems where code = 'de-1-5') where code = 'modified_bavarian';
