import { readFileSync, writeFileSync } from "node:fs";

const read = (f: string) => JSON.parse(readFileSync(new URL(`../data/${f}`, import.meta.url), "utf8"));
const countries: Array<{ iso2: string; name: string; region: string }> = read("countries.json");
const index: Record<string, number> = read("cost-index-2026.json");
const anchors: Array<{ iso2: string; amount: number; currency: string; per: string; year: number; source: string; note: string }> = read("living-anchors.json");
const fx = read("fx.json");

const PER_POINT = 255, FLOOR = 1500, CEIL = 24000, MID = 1.3, LO = 0.6, HI = 1.6;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
const r100 = (v: number) => Math.round(v / 100) * 100;
const q = (s: string) => `'${s.replace(/'/g, "''")}'`;
const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); const m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const region = Object.fromEntries(countries.map(c => [c.iso2, c.region]));
const byRegion: Record<string, number[]> = {};
for (const [k, v] of Object.entries(index)) (byRegion[region[k]] ??= []).push(v);
const regionMid = Object.fromEntries(Object.entries(byRegion).map(([k, v]) => [k, median(v)]));
const anchor = Object.fromEntries(anchors.map(a => [a.iso2, a]));

const NUMBEO = "https://www.numbeo.com/cost-of-living/rankings_by_country.jsp";
const rows: string[] = [];
const tally: Record<string, number> = { official: 0, modelled: 0, regional: 0 };

for (const c of countries) {
  const idx = index[c.iso2] ?? regionMid[c.region];
  const model = clamp(idx * PER_POINT, FLOOR, CEIL);
  let min = model, basis = "modelled", source = NUMBEO, note = "Estimated from the 2026 Numbeo cost of living index, scaled against official student-visa minimums in other countries";
  if (index[c.iso2] == null) {
    basis = "regional";
    note = `No index for this country, so this is the ${c.region} median of the same index. Treat it as a rough guide`;
  }
  const a = anchor[c.iso2];
  if (a) {
    const eur = (a.amount * (a.per === "month" ? 12 : 1)) / fx.per_eur[a.currency];
    min = clamp(eur, model * LO, model * HI);
    basis = "official"; source = a.source;
    note = `${a.note} (${a.year}).${min > eur ? " Raised to a realistic floor because the official figure is a bare minimum." : min < eur ? " Capped because the official figure is a proof-of-funds sum above typical living cost." : ""}`;
  }
  min = r100(min);
  const mid = r100(min * MID);
  tally[basis]++;
  rows.push(`  (${q(c.iso2)},${min},${mid},${q(basis)},${q(source)},${q(note)})`);
}

const sql = `insert into regions (code, name) values ('south-america','South America'),('middle-east','Middle East') on conflict (code) do nothing;

insert into countries (iso2, name, region_id)
select v.iso2, v.name, r.id
from (values
${countries.map(c => `  (${q(c.iso2)},${q(c.name)},${q(c.region)})`).join(",\n")}
) v(iso2, name, region) join regions r on r.code = v.region
on conflict (iso2) do nothing;

create table country_living_costs (
  country_id int primary key references countries(id) on delete cascade,
  min_eur numeric(10,2) not null check (min_eur >= 0),
  mid_eur numeric(10,2) not null check (mid_eur >= min_eur),
  basis text not null check (basis in ('official','modelled','regional')),
  source text not null,
  note text,
  as_of date not null default '${fx.as_of}'
);

insert into country_living_costs (country_id, min_eur, mid_eur, basis, source, note)
select c.id, v.min_eur, v.mid_eur, v.basis, v.source, v.note
from (values
${rows.join(",\n")}
) v(iso2, min_eur, mid_eur, basis, source, note) join countries c on c.iso2 = v.iso2;
`;
writeFileSync(new URL("../db/migrations/020_living_costs.sql", import.meta.url), sql);
console.log(tally, rows.length);
