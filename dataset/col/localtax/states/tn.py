"""Tennessee: 7% state sales tax (4% on food) plus one local option rate, from the TN rate table
for 2026 Q4 in SST layout.

Tennessee local rates don't stack. The file gives each county's rate (type 0) and each city's
total local rate (type 1), so a city row replaces the county row. Cities that straddle counties
have no city row; their parts get special codes (type 63, 9 + DOR county number + city number)
that the rate table alone doesn't tie to a city, so those cities get the county rate, except
Kingsport (below). Davidson County's 0.5% transit surcharge is in type 79 rows for every part of
the county, so it is added to every Davidson ZCTA. Food rates come from the food columns:
Hendersonville's city rate is 2.75% but 2.25% on food, and Davidson's food cut to 1.75% starts
2026-11-01, after the effective date.
"""

from ctx import TAX, sst_rates

STATE = "TN"
FILE = TAX / "TN_SST_rates_2026Q4.csv"
DAVIDSON = "47037"

# Kingsport (Sullivan and Hawkins counties) has no city row. Sullivan has two straddling-city
# codes: 98204 (2.5%) and 98206 (2.25% = county). The two Sullivan straddlers are Kingsport and
# Johnson City (a sliver near Piney Flats). Johnson City adds nothing over its counties (its
# Washington codes 99002/99003 equal Washington's 2.5%), so its Sullivan part is 98206 and
# Kingsport's is 98204. Cross-checked against Avalara (Kingsport 9.5% with a 0.25% city add-on;
# Johnson City 0% city). The boundary file TNB2026Q4AUG21.zip would settle it. 37665 is the only
# ZCTA where a straddling city changes the rate.
STRADDLING = {"4739560": "98204"}  # Kingsport city -> type 63 code

SOURCES = {
    "tn-sst-2026q4": {
        "name": "Tennessee DOR, local sales tax rate table 2026 Q4 (TNR2026Q4AUG21)",
        "url": "https://www.tn.gov/content/dam/tn/revenue/documents/taxes/sales/streamlined/TNR2026Q4AUG21.csv",
    },
    "tn-dor-rates": {
        "name": "Tennessee DOR, sales and use tax due dates and tax rates",
        "url": "https://www.tn.gov/revenue/taxes/sales-and-use-tax/due-dates-and-tax-rates.html",
    },
}

NOTES = [
    "Rates are 7% state plus one local rate of 1.5% to 2.75%, set by the county or by the city where a city covers most of the ZIP.",
    "Groceries pay a 4% state rate plus the local rate. Davidson County (Nashville) adds a 0.5% transit surcharge on everything.",
    "Davidson's lower 1.75% local rate on food starts 2026-11-01, so it isn't reflected. Local tax on a single item is capped above $1,600, which isn't modeled.",
]


def sales(ctx):
    rows = sst_rates(FILE)
    state = next(r for r in rows if r["type"] == "45")
    county = {"47" + r["code"]: r for r in rows if r["type"] == "0"}
    city = {"47" + r["code"]: r for r in rows if r["type"] == "1"}
    special = {r["code"]: r for r in rows if r["type"] == "63"}
    transit = {r["general"] for r in rows if r["type"] == "79"}
    assert transit == {0.005}, transit  # Davidson transit surcharge rows
    surcharge = transit.pop()
    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        local = county[c]
        p = ctx.place(z)
        if p and p.geoid in city:
            local = city[p.geoid]
        elif p and p.geoid in STRADDLING and c == "47163":
            local = special[STRADDLING[p.geoid]]
        g = state["general"] + local["general"]
        f = state["food"] + local["food"]
        if c == DAVIDSON:
            g, f = g + surcharge, f + surcharge
        out[z] = (round(100 * g, 4), round(100 * f, 4))
    return out
