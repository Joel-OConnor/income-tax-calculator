# Income Tax Calculator

A local web app that works out take-home pay from a salary or hourly rate, for tax year 2026, in any US state.

It's an estimate, not tax advice.

## What it does

- Takes annual salary or an hourly rate, plus bonus and tips, and shows gross and net by hour, day, week, month, quarter and year.
- Compares your pay now against a raise or cut, in dollars or percent.
- Sums up your tax in one sentence, then splits it into federal income tax, Social Security and Medicare, state income tax, local income tax and state payroll programs, with the brackets each dollar fell in.
- Handles 401k, IRA, Roth, HSA, FSA, commuter and health premium contributions, as dollars or a percent of pay, with employer match.
- Covers single, married filing jointly and head of household, with dependents and each child's age. On a joint return a spouse's own pay, age, 401k and IRA can be entered, so Social Security, contribution limits and state payroll caps apply to each of you.
- Includes the federal deductions for tips, overtime and people 65 or older.
- Includes the child tax credit, the earned income credit, and the state versions of both.
- Compares the same pay across all 50 states and DC.
- Charts tax against income and marks where the rules change.
- Estimates monthly living costs for your household by state or ZIP code (rent, groceries, childcare, car, health care and the rest), lets you change any line and add your own like a student loan or a mortgage, and shows what's left of take-home pay.
- Maps what's left over in every state, after that state's taxes and living costs.
- Maps every ZIP code in the country the same way, with that ZIP's rent, its metro area's prices, its own combined sales tax and its local income taxes. Pick a ZIP on the map to use it for your budget.
- Includes local income taxes (city, county and school district) for the home ZIP you enter, plus the taxes where you work if you give a work ZIP in the same state, and state payroll programs such as California SDI and New York paid leave.

## Running it

Needs Node 26 or later, which runs TypeScript directly.

```bash
npm install
```

```bash
npm run build:data
```

```bash
npm run dev
```

Then open http://localhost:3000. Your inputs are saved in a local SQLite file under `web/data/`, which is not in the repository.

```bash
npm test
```

## How it's put together

- `dataset/`: the tax figures for each year, one JSON file per jurisdiction, each value cited to the publication it came from and marked `primary`, `secondary` or `unverified`. `npm run build:data` validates everything and writes `dataset/dist/`, which the app syncs from at startup. See [dataset/README.md](dataset/README.md).
- `engine/`: a pure TypeScript library. `calculate(profile, data)` returns the full breakdown. No I/O.
- `web/`: the Next.js app.
- `dataset/col/`: the cost-of-living figures (HUD rents by ZIP code, USDA food plans, BLS spending, DOL childcare prices, BEA price levels by metro area), sales tax and local income taxes by ZIP from each state's official tables, and the ZIP outlines, with build scripts and the method. See [dataset/col/README.md](dataset/col/README.md).
- `oracle/`: scripts that compare the engine against [PolicyEngine US](https://github.com/PolicyEngine/policyengine-us), an independent open-source tax model. Optional, needs Python.
- `dataset/taxes/`: the list of every tax a household routinely pays, whether the calculator covers it, and the researched tables for the ones it doesn't yet (vehicle, gasoline, phone and utility taxes). Property tax for owners is built, from `dataset/col/property.py` (see "Owning a home" in [dataset/col/README.md](dataset/col/README.md)). See [dataset/taxes/README.md](dataset/taxes/README.md).

[PLAN.md](PLAN.md) has the design, what's been checked and how, and what's still left out.

## What it doesn't cover

Working in a different state from the one you live in, more than one job in different places, self-employment and investment income, and itemized deductions beyond state and local tax. Local tax needs a ZIP code: without one none is counted, and other states in the comparison leave it out. The spouse's own health premiums, HSA, FSA and employer match aren't separate inputs. Each state's page in the app lists the rules it leaves out.

Some 2026 figures weren't published when the data was built, so a few states use 2025 values. `npm run build:data` lists them.

Living costs are typical spending, not a quote. Transportation uses national spending, so it runs low in rural areas, and rent is HUD's fair market rent, which sits a little below the middle of the market.

## License

MIT. See [LICENSE](LICENSE).
