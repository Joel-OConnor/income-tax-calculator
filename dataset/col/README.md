# Cost-of-living data

What a household typically spends each month in each state, and rent by ZIP code. The app takes these costs out of take-home pay to show what is left over.

```
manual.json               figures read by hand from official pages, with citations
build_col.py              merges manual.json with the files in raw/ and writes generated/
prices.py                 metro price areas and population-weighted sales tax averages, for build_col.py
property.py               property tax rates and home values by ZCTA from the ACS, for build_col.py
build_geo.sh              ZIP and state outlines for the ZIP map, and each ZIP's interior point
fetch_tax.sh              downloads the sales tax, local income tax, geography and population files
localtax/                 sales tax and local income tax for every ZIP, one module per state
schema.ts                 the shape of the generated files, checked by ../build.ts
generated/col.json        state, metro and national figures (sent to the browser)
generated/zips.json       rent, price area, sales tax, local taxes and property tax for each ZIP code
generated/localtax.json   combined sales tax by ZCTA and local income taxes (from localtax/)
generated/zip-shapes.json ZIP and state outlines, TopoJSON in Albers USA
generated/zip-points.csv  a point inside each ZCTA, for point-in-polygon matching
raw/                      downloaded source files, not committed
```

## Rebuilding

1. Download the source files into `raw/`. HUD, BLS and DOL block scripted downloads, so open these in a browser and save them at the top level of `raw/`:
   - https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_safmrs.xlsx
   - https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_FMRs.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-size-2025.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-income-quintiles-before-taxes-2025.xlsx
   - https://www.bls.gov/cex/tables/calendar-year/mean/cu-all-detail-2025.xlsx
   - https://www.dol.gov/sites/dolgov/files/WB/NDCP2022-state-level-estimates-and-rankings.xlsx

   Everything else downloads with:

   ```bash
   sh fetch_tax.sh
   ```

   The ACS property tax tables come from `../taxes/fetch.sh` (into `raw/taxes/property/`).
   `fetch_tax.sh` covers the state sales tax tables, local income tax lists, the Census ZCTA relationship
   files (county, place and county subdivision), school district shapes, ACS population, BEA's metro
   and state price parities (MARPP and PARPP), OMB's 2023 metro delineation (`list1_2023.xlsx`) and
   the Census cartographic boundary files for ZCTAs and states the map outlines come from.

2. Build the ZIP outlines (needs the repo's `mapshaper` dev dependency), the sales and local
   taxes, then everything else. The Python steps need openpyxl and xlrd, which the oracle's
   virtual environment has.

   ```bash
   sh build_geo.sh
   ```

   ```bash
   ../../oracle/.venv/bin/python localtax/build_localtax.py
   ```

   ```bash
   ../../oracle/.venv/bin/python build_col.py
   ```

   `build_localtax.py` prints each state's ZIP average next to Tax Foundation's
   population-weighted rate as a sanity check. Name states (`build_localtax.py OH PA`) to build and
   check only those, and `localtax/show.py OH 43215` shows what one ZIP gets and why.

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
| Property tax (owners) | Census ACS 2020-2024 5-year, tables B25090 and B25082; 2025 1-year B25077 for home values | ZIP, blended with its county | Aggregate real estate taxes over aggregate home value, what owners report paying. Taxed on your home value, or the area's median owner-occupied value in 2025 dollars. See below. |
| Home insurance and upkeep (owners) | BLS Consumer Expenditure Survey, 2025 | National, by household size | Homeowners' "maintenance, repairs, insurance and other expenses" without condo and HOA charges, per owning household. Scaled by the services price parity. Insurance (31% of it) drops out when the mortgage escrows it. |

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
- A ZIP code in several HUD areas takes the area its main county is in. The main county and place are the ones sharing the most land with the ZIP's ZCTA. ZIPs with no ZCTA (post office boxes) take their state from the HUD area or the first three digits. They take the sales tax and local income taxes that every ZCTA with the same first three digits in their state shares; where those differ, the population-weighted sales tax of their price area's part of the state and no local income tax.

### Owning a home

Switching Housing to Own replaces rent with four things, each its own line so an override of one never stands in for another: your mortgage payment (yours to enter; 0 if paid off), utilities at what homeowners spend (21% more than the all-household average, since many renters' utilities are in their rent), property tax, and home insurance and upkeep. The map and the state comparison still price every place as renting, since a home you own doesn't move.

How the property tax rate is built (`property.py` has the full method and the reasons):

- **The rate** is aggregate real estate taxes over aggregate value of owner-occupied homes, ACS 2020-2024. It is not brought forward to 2025: the 2025 1-year rate runs lower because owners' value estimates rose faster than their bills, and checked against official 2025 effective rates the 2020-2024 figure came within about 5% at the median in New Jersey (by municipality) and Wisconsin (owner-weighted 0.98 by county, median 0.96), though single towns and counties are often off by 10% or more, while the 2025 one ran 15 to 20% low.
- **Small ZIPs lean on their county.** Each ZIP's rate is a geometric blend of its own and its main county's, weighted by its own precision, `w = 0.01 / (0.01 + (0.7 * cv)^2)`, where cv comes from the two margins of error. There is no size cutoff, so neighbors don't jump. Where mobile homes are more than a quarter of owner-occupied homes (B25032) the county's rate is used alone, since many states tax them as personal property. Of the 38,430 ZIP codes, 7% get mostly their own figure, 44% a blend and 37% mostly their county's. The other 12% have no ZCTA (post office boxes and the like) and take the owner-weighted figures of ZCTAs sharing their first three digits in their state, or the state's.
- **Counties** missing from the ACS (Connecticut's old counties) are summed from their ZCTAs; a dozen Alaska areas with no aggregate use median tax over median value.
- **Home values** are the ZIP's median, then its county's, then its state's, times the state's 2025 over 2020-2024 median value. A median Census reports only as $2,000,000 or more stays at $2,000,000 and is flagged.
- **What it leaves out.** Rebates paid apart from the bill (NJ ANCHOR, NY STAR credits, MN, MI, ME, VT refunds), exemptions that depend on the home's value (Texas takes $140,000 off for school taxes), and the gap between new buyers and long-time owners in the 14 states whose assessment limits reset on sale. The budget notes say so for the state in question; the sentences are in `manual.json` under `propertyTax`.

## The ZIP map: prices, sales tax and local income taxes

The ZIP map prices all 33,642 ZCTAs (2020 Census ZIP Code Tabulation Areas) on your pay.

| Piece | Source | How |
| --- | --- | --- |
| Outlines | Census 2020 cartographic boundary ZCTAs (1:500k) and 2024 states (1:5m) | Simplified to 6% with mapshaper, projected to Albers USA with Alaska and Hawaii moved in. Puerto Rico and the island areas are left out (no state tax data), and so are two far-west Aleutian ZIPs the projection drops. |
| Prices | BEA regional price parities 2024: metro areas (MARPP) and each state's nonmetro part (PARPP) | A ZIP takes its main county's metro area under OMB's 2023 delineation, the one BEA uses, else its state's nonmetro part. OMB now splits Connecticut into planning regions while the 2020 ZCTA files use its old counties, so a Connecticut ZIP takes the planning region of the town holding most of its land (town codes from the ZCTA to county subdivision file, matched to regions with the `fips` column of HUD's `FY27_FMRs.xlsx`). BEA publishes no nonmetro figure for Delaware, so Sussex County (Seaford micropolitan) takes Delaware's metro part (PARPP 10998, area `MP-DE`). |
| Sales tax | Each state's official rate table for 2026-10-01 (`fetch_tax.sh` lists them) | A combined state and local rate on general goods and on groceries for every ZCTA, built per state in `localtax/states/`. |
| Local income taxes | Official lists: Maryland's withholding memo, Indiana's Departmental Notice 1, Iowa's school surtax list, Ohio's Finder municipal and school district tables, Pennsylvania DCED's EIT register, New York's IT-201 instructions, and city and county pages elsewhere | Each tax is a rule the engine runs (rate on wages, on state taxable income, on state tax, brackets, thresholds, flat fees). ZIPs list the keys of the taxes their residents pay. |
| State payroll programs | Each agency's 2026 page (CA SDI, NY paid leave and disability, NJ, WA, OR and the rest) | In each state's file under `payrollTaxes`. Where the employer decides the employee's share, the most it can be is used. |
| Population | ACS 2020-2024, table B01003 | Weights the state, metro and national average sales tax, the map's color steps and the "typical ZIP". |

**Which city or town a ZIP belongs to.** A ZIP takes the taxes of the incorporated city or county subdivision that covers most of its land, or that covers at least a fifth of its land and holds most of its people. People are estimated without block data: the place's population spread evenly over its land. Otherwise it gets the county or unincorporated rate. School districts, Washington's rate areas and New Mexico's tax districts are matched by a point inside the ZIP. Border ZIPs can go either way, and some states run a point or two under Tax Foundation's averages because their rural ZIPs with only county rates outnumber the cities.

**Sales tax without double counting.** BEA's price levels come from CPI prices, which include sales tax, and the national survey spending includes it too. So a ZIP's rate replaces the area's typical rate inside the price: price × (1 + share × rate here) / (1 + share × typical rate). The share is the taxable part of each budget line (all of groceries at the grocery rate, all of eating out, 90% of car purchases, 70% of household goods and of clothing and personal care, 50% of entertainment, half of car upkeep, none of rent, utilities, insurance, health care, childcare, fares, gasoline or phone service).

**Assumptions.** Taxes assume you live and work in the ZIP (resident rates, and where-you-work taxes apply). Flat local fees are per worker. Overrides you make to the budget stay with your own ZIP on the map; your own expenses travel except a home payment.

### Known gaps in the tax data

Each state module's NOTES list its own. The main ones: Alabama police jurisdiction taxes and Colorado, Texas and Utah special districts that cover part of a county are not placed (no boundary files); Louisiana has no official statewide table, so its parish rates were read from the parish collectors' lookup; Kentucky's city occupational taxes have no official statewide list, so only cities with an official 2026 rate are in; Iowa's school surtax rates are tax year 2025 until the 2026 list is published; New York City's household and school tax credits, Ohio's credit for tax paid to a work city, and local low-income exemptions are not modeled; tribal sales taxes are left out.

## Cross-check

EPI's Family Budget Calculator (2025 prices, CC BY-NC-SA, so its figures are not stored here) uses the same rent, food and childcare sources for a "modest yet adequate" budget. On 2026-12-01, for a single adult at the basic level and leaving out health care and taxes, this came out 8% under EPI in San Francisco (ZIP 94110), 17% under in Holmes County, Mississippi (39095), and 21% over in Chicago's 60614, a pricier ZIP than the Cook County average EPI uses. The largest difference is transportation: EPI uses the CNT Housing and Transportation Index, which puts rural driving costs well above the national average this file uses.

## Known gaps

- Transportation is national spending, so it runs low for rural areas and high for dense cities with transit.
- Gas prices are not adjusted by state.
- Childcare prices are 2022 posted rates inflated with a national index, before any subsidy, and DOL warns its state medians should be used with caution.
- Fair market rents sit below the middle of the market and are a renter's figure. Owners switch Housing to Own for their own costs.
- Property tax is an average over all owners. In states whose assessment limits reset on sale (California most of all), a recent buyer pays more and a long-time owner less. Home insurance and upkeep are national averages that don't scale with the home's value.
- State averages hide big differences between cities and the rest of a state.
