"""Wisconsin: 5% state sales tax, a county tax (0.5% in most counties, 0.9% in Milwaukee County,
none in Waukesha and Winnebago) and the City of Milwaukee's 2%, from the SST rate file for
2027 Q1 (rows in effect on 2026-10-01).

The file lists every municipality as a city row; only Milwaukee (place 5553000) has a nonzero
rate. Food and food ingredients are exempt from state and local tax (Wis. Stat. 77.54(20n)),
which the file's food column doesn't show, so grocery is 0. Premier resort area taxes cover
only listed kinds of sellers and aren't in the file, so they're left out. No local income tax.
"""

from ctx import TAX, sst_rates

STATE = "WI"
FILE = TAX / "WI_SST_rates_2027Q1.csv"

SOURCES = {
    "wi-sst-2027q1": {
        "name": "Wisconsin DOR, Streamlined Sales Tax rate file 2027 Q1 (WIR2027Q1NOV20), rows in effect on 2026-10-01",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/WIR2027Q1NOV20.csv",
    },
    "wi-dor-rates": {
        "name": "Wisconsin DOR, sales and use tax rates FAQ",
        "url": "https://www.revenue.wi.gov/Pages/FAQS/pcs-taxrates.aspx",
    },
}

NOTES = [
    "Rates are 5% state plus 0.5% in most counties (0.9% in Milwaukee County, none in Waukesha and Winnebago). The City of Milwaukee adds 2%.",
    "Groceries are exempt. Premier resort area taxes (0.5% to 1.25% on some sellers in towns like Wisconsin Dells and Lake Delton) are left out.",
]


def sales(ctx):
    rows = sst_rates(FILE)
    state = next(r for r in rows if r["type"] == "45")
    county = {"55" + r["code"]: r["general"] for r in rows if r["type"] == "00"}
    city = {"55" + r["code"]: r["general"] for r in rows if r["type"] == "01" and r["general"] > 0}
    places = ctx.place_names(STATE)
    for g in city:
        if g not in places:
            raise ValueError(f"WI city code {g} is not an incorporated place")
    out = {}
    for z in ctx.zctas(STATE):
        g = state["general"] + county[ctx.county(z).geoid]
        p = ctx.place(z)
        if p and p.geoid in city:
            g += city[p.geoid]
        out[z] = (round(100 * g, 4), 0.0)
    return out
