"""Arkansas: 6.5% state sales tax plus county and city taxes, from the SST rate file for 2026 Q4.

The SST file keys county taxes by county FIPS (type 00) and city taxes by place FIPS (type 01);
the two add up. Food and food ingredients are exempt from the state tax from 2026-01-01
(Act 1008 of 2025; the file's state food rate is 0) but pay every city and county tax in full.
No local income tax.
"""

from ctx import TAX, sst_rates

STATE = "AR"
FILE = TAX / "AR_SST_rates_2026Q4.csv"

SOURCES = {
    "ar-sst-2026q4": {
        "name": "Arkansas DFA, Streamlined Sales Tax rate file 2026 Q4 (ARR2026Q4AUG28)",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/ARR2026Q4AUG28.csv",
    },
    "ar-dfa-food": {
        "name": "Arkansas DFA, recent changes in state taxes (state reduced food tax 0% from 2026-01-01)",
        "url": "https://www.dfa.arkansas.gov/office/taxes/excise-tax-administration/sales-use-tax/recent-changes-in-sales-use-tax/recent-changes-in-state-taxes/",
    },
}

NOTES = [
    "Rates add the 6.5% state tax, the county tax and the city tax where a city covers most of the ZIP's land. Many city ZIPs (Fayetteville, Springdale, Conway, Pine Bluff) reach far into the countryside and show only the county rate, so city residents there pay more than shown.",
    "Groceries are free of the state tax from 2026 but still pay the full city and county taxes.",
]


def sales(ctx):
    rows = sst_rates(FILE)
    state = next(r for r in rows if r["type"] == "45")
    county = {"05" + r["code"]: r for r in rows if r["type"] == "00"}
    city = {"05" + r["code"]: r for r in rows if r["type"] == "01"}
    out = {}
    for z in ctx.zctas(STATE):
        g, f = state["general"], state["food"]
        c = county.get(ctx.county(z).geoid)
        if c:
            g, f = g + c["general"], f + c["food"]
        p = ctx.place(z)
        if p and p.geoid in city:
            g, f = g + city[p.geoid]["general"], f + city[p.geoid]["food"]
        out[z] = (round(100 * g, 4), round(100 * f, 4))
    return out
