"""Missouri sales tax from the DOR Jurisdiction and Total Rate Database, Q4 2026, and the 1%
earnings taxes of Kansas City and St. Louis.

Each row of the jurisdiction file is one combination of county FIPS, city FIPS (the Census place
code; 00000 = unincorporated) and up to five special district codes, with its total sales rate
and its total rate on food (state food rate 1.225% plus every local tax). For each county+city
pair the rows that carry a CID, TDD or PID (parcel-level retail districts) are dropped, and the
lowest remaining total is used. That keeps ambulance, fire, emergency services, zoo and similar
district taxes when they cover the whole city or county (every row has one) and leaves them out
when they cover only part of it, since the file can't say which part. A CID/TDD/PID that is on
every row of a county+city pair covers the whole city (e.g. Kirkwood's TDD00239, St. Ann's
TDD00216, the north St. Louis County TDD00241), so it is kept like any other citywide district.
"""

from collections import defaultdict

from ctx import TAX, xlsx_rows

STATE = "MO"

SOURCES = {
    "mo-juris-total": {
        "name": "Missouri DOR, jurisdiction and total rate database, Q4 2026",
        "url": "https://dor.mo.gov/taxation/business/tax-types/sales-use/documents/dor-jurisdiction-total-rate-q4-2026.xlsx",
    },
    "mo-rate-db": {
        "name": "Missouri DOR, rate database, Q4 2026",
        "url": "https://dor.mo.gov/taxation/business/tax-types/sales-use/documents/dor-rate-database-q4-2026.xlsx",
    },
    "mo-stl-etax": {
        "name": "City of St. Louis Collector of Revenue, earnings tax",
        "url": "https://www.stlouis-mo.gov/government/departments/collector/earnings-tax/index.cfm",
    },
    "mo-kc-etax": {
        "name": "City of Kansas City, MO, earnings tax",
        "url": "https://www.kcmo.gov/city-hall/departments/finance/earnings-tax",
    },
}

NOTES = [
    "Rates are Missouri DOR totals for 2026-10-01. Groceries pay a 1.225% state rate plus all local sales taxes.",
    "Ambulance and fire district taxes are included only where they cover the whole city or county. Shopping-district taxes (CID, TDD) are left out unless they cover a whole city, as in Kirkwood and St. Ann.",
    "Kansas City and St. Louis residents pay a 1% earnings tax on wages.",
]

PARCEL = ("CID", "TDD", "PID")

# DOR still codes Ste. Genevieve County 193, its FIPS code before 1979; Census uses 186.
COUNTY_FIX = {"29193": "29186"}

# DOR's city codes are FIPS 55 place codes, and also cover unincorporated communities (city rate
# 0). A few cities keep an older code than the 2020 Census place, a few numbers away in the same
# alphabetical slot: Census place -> DOR code. Checked that the DOR code is in the same county,
# unused by any other Census place, and carries a city tax.
# Lake St. Louis, Flint Hill, Ste. Genevieve and St. Mary are matched by elimination too: in their
# county they are the only incorporated places with no DOR code, and the only DOR codes there with a
# city rate and no Census place sit next to their names in FIPS order (rate database type '01').
CODE_FIX = {
    "2941348": "41330",  # Lee's Summit (Jackson and Cass)
    "2973978": "73960",  # Truesdale (Warren)
    "2940043": "40178",  # Lake St. Louis (St. Charles), city 2%
    "2924688": "24670",  # Flint Hill (St. Charles), city 1%
    "2964180": "64352",  # Ste. Genevieve (Ste. Genevieve), city 2%
    "2965034": "65054",  # St. Mary (Ste. Genevieve), city 1.5%
}
STATE_GENERAL, STATE_FOOD = 4.225, 1.225


def _totals():
    """{(county FIPS 5, city 5 or '00000'): (general %, food %)}."""
    rows = xlsx_rows(TAX / "MO_jurisdiction_total_rate_q4_2026.xlsx")
    head = rows[0]
    if head[:3] != ["State Fips", "County Fips", "City Fips"] or head[9] != "Sales" or head[11] != "Food":
        raise ValueError(f"MO: unexpected columns {head}")
    groups = defaultdict(list)
    for r in rows[1:]:
        if r[0] != 29:
            continue
        county = "29" + f"{int(r[1]):03d}"
        key = (COUNTY_FIX.get(county, county), f"{int(r[2]):05d}")
        parcel = {str(d) for d in r[3:8] if d and str(d)[:3] in PARCEL}
        groups[key].append((parcel, (round(r[9] * 100, 4), round(r[11] * 100, 4))))
    best = {}
    for key, rs in groups.items():
        citywide = set.intersection(*(p for p, _ in rs))
        vals = [v for p, v in rs if p <= citywide]
        if vals:
            best[key] = min(vals)
    for k, (g, f) in best.items():
        if g < STATE_GENERAL or f < STATE_FOOD:
            raise ValueError(f"MO: odd rates {k} {(g, f)}")
    return best


def sales(ctx):
    tot = _totals()
    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        rate = tot.get((c, "00000"))
        p = ctx.place(z)
        if p:
            city = CODE_FIX.get(p.geoid, p.geoid[2:])
            hit = tot.get((c, city)) or next(
                (tot[(a.geoid, city)] for a in ctx.counties(z) if (a.geoid, city) in tot), None)
            if hit:
                rate = hit
        if c == "29510":  # St. Louis city is its own county; its only rows carry city 65000
            rate = tot[("29510", "65000")]
        if rate is None:
            raise ValueError(f"MO: no rate for {z} county {c}")
        out[z] = rate
    return out


KANSAS_CITY = "2938000"
ST_LOUIS = "29510"


def income(ctx):
    jurisdictions = {
        "MO-kansas-city": {
            "name": "Kansas City earnings tax",
            "state": STATE, "level": "city", "base": "wages", "rate": 0.01, "source": "mo-kc-etax", "situs": "both",
        },
        "MO-st-louis": {
            "name": "St. Louis earnings tax",
            "state": STATE, "level": "city", "base": "wages", "rate": 0.01, "source": "mo-stl-etax", "situs": "both",
        },
    }
    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if ctx.county(z).geoid == ST_LOUIS:
            assign[z] = ["MO-st-louis"]
        elif p and p.geoid == KANSAS_CITY:
            assign[z] = ["MO-kansas-city"]
    return jurisdictions, assign


if __name__ == "__main__":
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from ctx import Ctx

    ctx = Ctx()
    tot = _totals()
    cities = {k[1] for k in tot}
    names = ctx.place_names(STATE)
    print("DOR cities with no Census place:", sorted(c for c in cities if c != "00000" and "29" + c not in names))
    miss = defaultdict(int)
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p and not any((a.geoid, CODE_FIX.get(p.geoid, p.geoid[2:])) in tot for a in ctx.counties(z)):
            miss[p.name] += 1
    print("Census places in ZCTAs with no DOR row:", dict(miss))
