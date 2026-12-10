# Every tax a household routinely pays

This is the list of taxes most US households pay as part of ordinary life, what each one costs, how finely it varies by place, and whether the calculator has the data to price it anywhere in the country. It was researched on 2026-12-09 and checked against primary sources on 2026-12-10.

Short version: nothing national is missing from the list. The calculator already computes the five biggest taxes on a paycheck and the sales tax. Property tax for homeowners, the one gap that mattered for most people, is now built in (see `../col/README.md`, "Owning a home"). The data for everything else is in `research/` and not wired into the engine yet.

```
README.md      this file
research/      the tables, one folder per tax, every row with a source URL
sources.json   all 255 sources looked at, plus 130 findings from the checking pass
fetch.sh       downloads the official files behind research/ into ../col/raw/taxes/
```

## 1. Paid by most households everywhere

| Tax | Who pays | Typical cost | Varies by | In the calculator | Data in hand |
|---|---|---|---|---|---|
| Federal income tax | Every earner above the standard deduction | Depends on income | Nothing (national) | Yes | Complete |
| Social Security and Medicare | Every wage earner | 7.65% of wages | Nothing | Yes | Complete |
| State income tax | Wage earners in 41 states and DC | 0% to about 10% of wages | State | Yes | Complete |
| Sales tax | Everyone who buys things | 0% to about 10% of taxable spending | ZIP | Yes, folded into prices | Every ZIP. The taxable share of each budget line is one national number, see section 6 |
| Property tax | 65% of households own. Renters pay it inside rent | Median $3,119 a year, 0.94% of home value. 0.30% in Hawaii to 1.89% in New Jersey | ZIP | Yes, with Housing set to Own | Every ZIP: its own rate blended with its county's by precision (7% mostly its own, 44% a blend, 37% mostly the county's, 12% from neighboring ZCTAs) |
| Vehicle registration and fees | 91% of households have a vehicle | $246 a year on average, already inside the vehicle upkeep line | State, and county or town in about half the states | Partly, at the national average with no place difference | All 51 state fees. Annual value-based taxes need local rate tables for 11 states, of which 6 are found |
| Gasoline tax | Same 91% | About 700 gallons a year. 18.4 cents federal plus 9 to 74 cents state per gallon, so roughly $190 to $650 a year | State, plus county in about 10 states | Partly, inside the gasoline line with no place difference | All 51 states for 2026 including this year's suspensions. County tables for FL, NV, GA, NY, HI, IL |
| Phone taxes and fees | Nearly every household | State and local charges run about 8% of a typical bill, from 3% in Idaho to 17% in Illinois, plus federal universal service | State, and city in a few states | No. The phone line has no place adjustment at all | Flat 911 and 988 fees for every state (2024 values), the federal factor, and local tables for FL and CA. Illinois publishes a file that is not parsed yet |

## 2. Paid by most households in some states

These are routine where they exist and absent elsewhere, so a national list tends to drop them. For a where-should-I-live calculator they are exactly the ones that matter.

| Tax | Where | In the calculator | Data in hand |
|---|---|---|---|
| Local income tax | 14 states, mostly OH, PA, IN, MD, KY, MI, IA | Yes, 2,361 jurisdictions | Complete except Ohio's 153 joint economic development districts (0.75% to 2.75%), now found as a file |
| State payroll taxes (disability, paid leave, unemployment) | 16 states, 23 programs | Yes | Complete. Maryland starts 2027-01-01 |
| Annual tax on a vehicle's value | 14 states by formula, 11 by local rate. About 41% of households | No | State formulas for MI, WY, LA, KS, CT, MO, SC, WV, AL, MS. Local rates for CT, NC, KS, VA, SC, MO, and located but not parsed for AL, AR, KY, WV |
| Sales tax on gasoline, and county fuel taxes | CA, IL, IN, MI (ended 2026), NY, GA, FL, HI, NV and others | No | In `research/fuel/` |
| Tax on home electricity and gas | 14 states tax it at the state level, 5 only locally, and DC, FL, MD, VT, VA through per-unit or gross receipts charges | No. Rent already includes utilities, so this matters only as a place difference | Every state's rule, plus city or district tables for FL, KY, MO, CA, NY, AZ, UT |
| Restaurant meals taxed above the general rate | CT, ME, NH, VT, DC, RI, MA at the state level, and about 700 localities in 15 states | No, dining uses the general rate | In `research/sales-base/` |
| Clothing exempt from sales tax | PA, NJ, MN, VT, and partly MA, RI, NY | No | All 51 states confirmed |
| Local insurance premium tax | Kentucky only: 417 cities and counties, median 7% on auto and home policies, plus a 1.8% state surcharge | No | Complete for 2026-27 |

## 3. Common, but not a majority or not routine

These should be opt-in inputs or footnotes, never defaults.

| Tax | Who pays | Cost | Data in hand |
|---|---|---|---|
| Alcohol excise | 54% to 67% of adults drink, under half in 22 states | About $75 per adult a year, $133 per drinker, federal and state together | State rates for 29 states read from statute, federal rates |
| Hotel and lodging tax | About 60% of adults in a year, only on trips | Median 14% of the room rate | National only. No local table built |
| Air travel taxes | 45% of adults in a year | 7.5% of the fare plus $5.30 a segment, $5.60 security, up to $4.50 airport charge | Complete, including each airport's charge |
| Cigarette tax | 10% of adults | About $890 a year per smoker | All 51 state rates. About 700 local taxes not collected |
| Tax on interest, dividends and capital gains | 34% of returns report interest, 21% dividends | Depends | Federal rules for 2026, state special rules, share of returns by ZIP |
| Vapor, cannabis, soda taxes, lottery | Each well under half | Varies | Partial. Not worth modeling |

## 4. Already inside prices or wages

Households bear these but never see a bill, and the spending figures the calculator uses already include them. They belong in an "of which tax" note at most. Adding them would count them twice.

- Tariffs: about $820 to $1,050 per household a year from the tariffs added since January 2025.
- Employer payroll taxes: the employer's 7.65%, federal unemployment tax, and state unemployment tax (per-worker figures by state are in `research/federal-indirect-other-income/`).
- Corporate income tax and business property tax passed into prices.
- State insurance premium tax, about 2% of every premium.
- Property tax inside rent. HUD's rent figure is gross rent, so renters get no property tax line.

## 5. One-time taxes

- Sales tax on buying a vehicle. The calculator applies the ZIP's general rate to the car payment line. Ten states use a different rate (for example NC 3%, MD 6.5%, VA 4.15%, OK 4.5% combined), and that table is in `research/vehicle/`.
- Real estate transfer and mortgage recording taxes when buying or selling a home. A verified 51-row table is in `research/travel-insurance-transfer/`, with 44 states confirmed and local add-ons for PA, MD, OH, WA, NV.

## 6. What to build, in order

1. **Property tax for owners, by ZIP.** Built: `../col/property.py` makes the rates and the budget has an Own setting. Two changes from the plan first written here, after checking against official rates: the 2020-2024 rate is used as is rather than scaled to 2025 (at the median it lands within about 5% of official 2025 rates in New Jersey and Wisconsin, though single towns and counties are often off by 10% or more, and the scaled one ran 15 to 20% low), and the ZIP and county rates are blended at every size by precision rather than cut off at 500 and 2,000 owner homes. In the 14 states whose assessment limits reset on sale (AL, AR, CA, DC, FL, GA, LA, MD, MI, NM, OK, SC, TX, WY; Louisiana and Oklahoma not checked against state law) the figure describes the average owner, and a new buyer pays more; the budget says so. Rebates paid separately from the bill (NJ ANCHOR, the NY STAR credit, MN, MI, ME, VT) are named in the notes but not subtracted yet, using `property-relief/` is the next step.
2. **Vehicle taxes as a place adjustment.** Take the national $246 out of the upkeep line and put the state or local amount back. Stop scaling that slice by price level and stop charging sales tax on half of it. Switch the purchase line to the vehicle-specific rate.
3. **Gasoline tax as a place adjustment.** Carve the tax out of the gasoline line and put the state's own tax back, using gallons per household by state.
4. **Sales tax base by state.** Let the taxable share of clothing, dining and utilities vary by state, and add local meals taxes. The add-on can be negative (Denver taxes restaurant food below its general rate).
5. **Phone taxes.** Flat fees per line plus the percentage taxes on the voice share of the bill. Do not multiply a headline rate by the whole bill.

## 7. Smaller things the checks turned up

- About a quarter of state and local government workers are outside Social Security, and the calculator charges them 6.2% anyway. Public pension contributions, FERS and Railroad Retirement are not modeled either. This is the largest error for the people it touches.
- Washington workers' compensation has an employee share ($0.189 an hour in 2026, about $363 a year full time). The project notes it but does not compute it. Oregon and New Mexico have much smaller versions.
- State health insurance mandate penalties (CA, DC, MA, NJ, RI), Maryland's $60 Bay Restoration Fee, Pennsylvania per capita and occupation taxes, the Philadelphia School Income Tax, Colorado and Minnesota retail delivery fees, Hawaii's excise tax on rent.
- Water, sewer and trash charges are paid by about half of households as separate bills. They are fees, not taxes, and the rent figure covers them for renters.
- Alaska's dividend ($1,200 in 2026) is a negative tax that is not modeled.
- `dataset/src/2026/states/ID.json` says both that the $155 grocery credit is included and that it is not modeled. One of those is wrong.

## 8. What is still unverified

Each table carries a check column. Rows marked unchecked or unverified should stay out of the dataset until someone reads a primary source.

- Property tax: only New Jersey and Wisconsin were tested against official rates. No cap state was. The other 25 states have no row in the assessment limit list, which does not mean they have no cap.
- Property tax relief: 32 of 92 programs are unchecked, mostly senior-only. Michigan and Maine 2026 amounts are not published yet.
- Vehicles: whether local sales tax applies to a vehicle purchase is unverified for 23 states. Local rate tables are missing for Mississippi and for Virginia's relief percentages. County add-on fees (TN, OH, KY, ID, IL) are not collected.
- Gasoline: 13 states' rates were not rechecked beyond EIA's table, which was wrong for Illinois and Utah. Vermont's rate is an estimate. Alabama and Oregon local lists are from 2019 and 2018.
- Utilities: flat 911 and 988 fees are 2024 values. Washington city rates are from 2018.
- Local meals taxes: no lists for KY, NE, OK, IL suburbs, MO, or Colorado beyond Denver. South Carolina's is from fiscal 2023-24.
- Alcohol: 22 states have no rate read from a state source.
- Transfer tax: 7 states could not be confirmed either way, including Indiana and Utah.

## Rebuilding and licensing

```bash
sh dataset/taxes/fetch.sh
```

That downloads about 90 official files that answer a plain request. Sites that refuse scripts are listed in `sources.json` with `fetch` set to `manual-browser-download`, and the facts read from them are in `research/` with a URL on each row.

Everything in `research/` comes from government sources and is free to reuse, with two notes. `cross-checks/dccfo_2023_tax_burdens_51_cities_by_income.csv` is from the DC Chief Financial Officer's 51-city study, licensed CC BY 3.0 US, so keep the attribution and do not treat that file as MIT. Tax Foundation tables (CC BY-NC) and ITEP's Who Pays (all rights reserved) were used only to cross-check and are not stored here. If their figures are ever wanted, download them at test time.

Sanity check for whatever gets built: Census puts state and local taxes at $7,246 per person for fiscal 2024, of which property tax is 29%, general sales tax 25% and individual income tax 21%. A middle-income household pays about 8.5% of income in state and local taxes directly, from about 5% in Alaska to 14% in Hawaii.
