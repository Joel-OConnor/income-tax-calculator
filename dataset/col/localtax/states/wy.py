"""Wyoming: 4% state sales tax plus county option taxes (general, specific purpose, economic
development), summed per county in the SST rate file for 2027 Q1 (rows in effect on 2026-10-01).

Two resort districts in Teton County add 2% (SST type 69): Teton Village (code 02290) and Grand
Targhee (02291). Teton Village is matched as a Census CDP covering most of a ZCTA's land (today
it covers 41% of 83025, so no ZCTA gets it); Grand Targhee covers only the ski area's base. Food for home consumption is exempt from
state and county taxes (W.S. 39-15-105), which the file's food column doesn't show, so grocery
is 0. No local income tax.
"""

from ctx import TAX, sst_rates

STATE = "WY"
FILE = TAX / "WY_SST_rates_2027Q1.csv"
TETON_VILLAGE = ("5675935", "02290")  # Census CDP, SST resort district code

SOURCES = {
    "wy-sst-2027q1": {
        "name": "Wyoming DOR, Streamlined Sales Tax rate file 2027 Q1 (WYR2027Q1NOV10), rows in effect on 2026-10-01",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/WYR2027Q1NOV10.csv",
    },
    "wy-rate-charts": {
        "name": "Wyoming DOR Excise Tax Division, sales and use tax rate charts",
        "url": "https://excise-tax-div.wyo.gov/sales-use-tax-rate-charts",
    },
}

NOTES = [
    "Rates are set by county: 4% state plus 0% to 3% county taxes. The 2% resort district taxes in Teton Village and Grand Targhee cover less than half of any ZIP, so ZIP 83025 shows Teton County's 7%.",
    "Groceries are exempt. Crook, Fremont and Laramie counties add taxes on 2027-01-01, which aren't shown.",
    "Evanston's main ZIP 82930 has most of its land in Summit County, Utah, so the map files it under Utah. In Evanston itself the rate is 5% (4% state plus Uinta County's 1%).",
]


def sales(ctx):
    rows = sst_rates(FILE)
    state = next(r for r in rows if r["type"] == "45")
    county = {"56" + r["code"]: r["general"] for r in rows if r["type"] == "00"}
    district = {r["code"]: r["general"] for r in rows if r["type"] == "69"}
    out = {}
    for z in ctx.zctas(STATE):
        # The ZCTA's main Wyoming county (a ZCTA mapped to WY whose main county is elsewhere
        # would otherwise miss the lookup).
        c = next(a.geoid for a in [ctx.county(z), *ctx.counties(z)] if a.geoid in county)
        g = state["general"] + county[c]
        p = ctx.place(z, incorporated_only=False)
        if p and p.geoid == TETON_VILLAGE[0]:
            g += district[TETON_VILLAGE[1]]
        out[z] = (round(100 * g, 4), 0.0)
    return out
