# Where the reference data comes from

Everything below is an estimate or an indicative conversion. None of it replaces what a university or immigration authority publishes, and the product says so wherever the numbers appear.

## Living costs (`country_living_costs`, migration 020)

Each country has a yearly minimum and a typical figure in euros, a basis, and a source.

- **official** (24 countries): the country's own student-visa proof-of-funds figure, annualised. Where that figure is a bare minimum far below real living cost it is raised to 60 percent of the modelled value, and where it is a proof-of-funds sum far above living cost it is capped at 160 percent. The note on each row says which happened. Sources: Federal Foreign Office (Germany), UK Statement of Changes HC 584, IRCC (Canada), Home Affairs (Australia), service-public (France), IND (Netherlands), Migrationsverket (Sweden), UDI (Norway), nyidanmark (Denmark), and the cantons for Switzerland. Several come through university and ICEF summaries, linked on each row.
- **modelled** (131 countries): 255 euros a year per point of the 2026 Numbeo cost of living index, between 1,500 and 24,000. The constant was fitted against the official countries.
- **regional** (52 countries): the median index of the same region. A rough guide only.
- **typical** is the minimum times 1.3.

Rates: ECB reference rates of 1 July 2026, with NZD, SGD, KRW and CNY from 31 December 2025.

Open points: the Numbeo index is a commercial dataset, so confirm the licence before relying on it commercially, or replace it with World Bank ICP price levels. Finland, Italy and Portugal were refreshed from 2026 official sources. Czechia, Japan, Korea, China and Singapore still use 2024 figures and should be refreshed. Regenerate with `npx tsx scripts/living-costs.ts` after editing the files in `data/`.

## Grade conversion (`grade_scales`, migration 022)

Grades are mapped to a common scale where 70, 60, 50 and 40 are the UK first, 2:1, 2:2 and third boundaries, by straight lines between published breakpoints. Two grades more than 3 points apart on that scale are treated as clearly met or unmet, closer than that as unknown.

Sources: NUC class bands (Nigeria); UK university equivalency tables from Edinburgh, Aberystwyth, Loughborough, Liverpool, Cardiff, Dundee, Surrey and Westminster for the US, Canadian, Ghanaian, Kenyan, French and percentage scales, and Loughborough, Sheffield, QMUL, Southampton, Warwick and Aston tables for Uganda, Tanzania, South Africa, India and Pakistan. Universities differ, and some are more lenient than the NUC bands, so this is deliberately conservative. India and Pakistan are the widest spread: UK universities sort their institutions into tiers with different cut-offs, so those rows use mid-tier values and a student from a top-tier institution may be rated a little low. Each scale row carries its source.

Scales with no mapping (for example a 10-point scale) fall back to a plain ratio with the same indicative margin.
