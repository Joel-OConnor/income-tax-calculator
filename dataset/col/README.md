# Cost-of-living data

What a household typically spends each month in each state, and rent by ZIP code. The app takes these costs out of take-home pay to show what is left over.

```
manual.json          figures read by hand from official pages, with citations
build_col.py         merges manual.json with the files in raw/ and writes generated/
schema.ts            the shape of the generated files, checked by ../build.ts
generated/col.json   state and national figures (sent to the browser)
generated/zips.json  rent and place name for each ZIP code (looked up on the server)
raw/                 downloaded source files, not committed
```

## Rebuilding

1. Download the source files into `raw/`. HUD, BLS and DOL block scripted downloads, so open these in a browser:
   - https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_safmrs.xlsx
   - https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_FMRs.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-size-2025.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-income-quintiles-before-taxes-2025.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean/cu-all-detail-2025.xlsx
   - https://www.dol.gov/sites/dolgov/files/WB/NDCP2022-state-level-estimates-and-rankings.xlsx

   The Census files download fine with curl:
   - https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt
   - https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_place20_natl.txt

2. Run the build. It needs openpyxl, which the oracle's virtual environment already has.

   ```bash
   ../../oracle/.venv/bin/python build_col.py
   ```

3. From the repository root, validate and copy into `dist/`:

   ```bash
   npm run build:data
   ```

For a new year, update the file names in `build_col.py` and the URLs above, and the figures in `manual.json`.

## Where each number comes from

Every dollar figure is monthly, in October 2026 prices unless noted.

| Budget line | Source | Geography | How |
| --- | --- | --- | --- |
| Rent and utilities | HUD Fair Market Rents, fiscal 2027 | ZIP (Small Area FMR), else state | Gross rent at the 40th percentile of recent movers, which includes every utility but phone. A state's figure is its counties averaged by 2024 population. |
| Groceries | USDA food plans, October 2026 | National, scaled by state | Each person's cost by age, averaged across sexes, with USDA's household-size factor. Scaled by BEA's goods price parity, or for Alaska and Hawaii by USDA's own thrifty-plan prices there. |
| Childcare | DOL National Database of Childcare Prices, 2020 to 2022 | State | Median full-time weekly price, times 52 over 12, inflated with the CPI for day care and preschool. Infant under 2, toddler 2, preschool 3 and 4, school age 5 to 12. |
| Everything else | BLS Consumer Expenditure Survey, 2025 | National, by household size | Mean spending for households of the same size, inflated with CPI-U. Goods lines scaled by the state's goods price parity, services by its other-services parity. Auto insurance scaled by NAIC's state average over the countrywide one. |

Lines left out on purpose: health insurance premiums and retirement saving (take-home pay already has them out), Social Security and pensions, cash gifts, education, tobacco and miscellaneous.

### Lifestyle levels

| Level | Food plan | Home | Childcare | Other lines |
| --- | --- | --- | --- | --- |
| Basic | Low-cost | A studio for one adult, else as moderate | Home daycare | Second income fifth |
| Moderate | Moderate-cost | One bedroom for the adults, a second for one or two children, a third for three or four | Center | Middle income fifth |
| Comfortable | Liberal | One bedroom more than moderate | Center | Fourth income fifth |

The income fifths come from the survey's quintile table: each fifth's spending over all households', both first divided by the square root of their household size, so the larger households in the higher fifths do not read as richer than they are.

### Adjustments worth knowing

- The survey's figures by household size are noisy (three-person households spent more on entertainment than four-person ones in 2025). Where a bigger household spent less, the neighboring sizes are averaged, weighted by the number of households, so a cost never falls as the household grows. `build_col.py` prints which lines this touched into `spending.note`.
- Internet service is its own line, so it is taken out of the survey's "other household expenses" at its share of that item.
- Childcare survey years before 2020 are not used. A missing price is filled from the state's other kind of care, scaled by how the two compare nationally, and then from the national median. Indiana and New Mexico have no data at all.
- A ZIP code in several HUD areas takes the area its main county is in. The main county and place are the ones sharing the most land with the ZIP's ZCTA. ZIPs with no ZCTA (post office boxes) take their state from the HUD area or the first three digits.

## Cross-check

EPI's Family Budget Calculator (2025 prices, CC BY-NC-SA, so its figures are not stored here) uses the same rent, food and childcare sources for a "modest yet adequate" budget. On 2026-12-01, for a single adult at the basic level and leaving out health care and taxes, this came out 8% under EPI in San Francisco (ZIP 94110), 17% under in Holmes County, Mississippi (39095), and 21% over in Chicago's 60614, a pricier ZIP than the Cook County average EPI uses. The largest difference is transportation: EPI uses the CNT Housing and Transportation Index, which puts rural driving costs well above the national average this file uses.

## Known gaps

- Transportation is national spending, so it runs low for rural areas and high for dense cities with transit.
- Gas prices are not adjusted by state.
- Childcare prices are 2022 posted rates inflated with a national index, before any subsidy, and DOL warns its state medians should be used with caution.
- Fair market rents sit below the middle of the market and are a renter's figure. Owners should put their own housing costs in place of rent.
- State averages hide big differences between cities and the rest of a state.
