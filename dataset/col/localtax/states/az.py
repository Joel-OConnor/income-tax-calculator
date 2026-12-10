"""Arizona: transaction privilege tax (TPT) from ADOR's rate table for October 2026.

General rate: the county row's retail rate (business code 017, which already includes the 5.6%
state rate and the county excise tax), plus the city's 017 rate when an incorporated city covers
most of the ZCTA. Groceries: the state and counties don't tax food for home consumption, so the
grocery rate is the city's code 062 rate, or 0 for cities without a 062 line and outside cities.
"""

from __future__ import annotations

from datetime import date

from ctx import TAX, csv_rows, norm

STATE = "AZ"

SOURCES = {
    "az-dor-tpt": {
        "name": "Arizona DOR, TPT rate table, all business classifications, effective October 1, 2026 (CSV)",
        "url": "https://azdor.gov/sites/default/files/document/TPT_RATETABLE_ALL_10012026.csv",
    },
}

NOTES = [
    "Rates are the state and county retail rate plus the city rate where a city covers most of the ZIP.",
    "Groceries are exempt from state and county tax; about two thirds of cities still tax them, and that city rate is used.",
    "Tribal sales taxes on reservations (such as the Navajo Nation's) aren't in ADOR's tables and are left out.",
]

ON = date(2026, 10, 1)
FILE = TAX / "AZ_TPT_RATETABLE_ALL_10012026.csv"

# ADOR region codes that are counties (the plain county row, not a reservation or district row).
COUNTY_CODES = {
    "APA": "Apache", "COC": "Coconino", "COH": "Cochise", "GLA": "Gila", "GRA": "Graham",
    "GRN": "Greenlee", "LAP": "La Paz", "MAR": "Maricopa", "MOH": "Mohave", "NAV": "Navajo",
    "PMA": "Pima", "PNL": "Pinal", "STC": "Santa Cruz", "YAV": "Yavapai", "YMA": "Yuma",
}
# Special taxing districts that share a city's rate inside it (same rate, not an add-on).
SKIP = {"PZ", "QD"}
# Towns incorporated after 2020 that the Census 2020 place file still has as CDPs.
NEW_TOWNS = {"SZ": "San Tan Valley CDP"}


def _d(s: str) -> date:
    m, d, y = s.split()[0].split("/")
    return date(int(y), int(m), int(d))


def rates():
    """{region code: (name, {business code: rate})} for rows in effect on ON."""
    rows = csv_rows(FILE)
    head = {h: i for i, h in enumerate(rows[0])}
    out: dict[str, tuple[str, dict[str, float]]] = {}
    for r in rows[1:]:
        code = r[head["BusinessCode"]]
        if code not in ("017", "062") or r[head["TaxRateType"]] != "Percent":
            continue
        if not (_d(r[head["RateStartDate"]]) <= ON <= _d(r[head["RateEndDate"]])):
            continue
        reg = r[head["RegionCode"]]
        name, by = out.setdefault(reg, (r[head["RegionName"]], {}))
        if code in by:
            raise ValueError(f"AZ: two {code} rows for {reg}")
        by[code] = float(r[head["TaxRate"]])
    return out


def sales(ctx):
    table = rates()
    by_county = ctx.county_by_name(STATE)
    county = {}
    for reg, cname in COUNTY_CODES.items():
        fips = by_county[norm(cname)]
        county[fips] = table[reg][1]["017"]
    if len(county) != 15:
        raise ValueError("AZ: expected 15 counties")

    places = {norm(n): g for g, n in ctx.place_names(STATE).items()}
    cdps = {n: g for g, n in ctx.place_names(STATE, incorporated_only=False).items()}
    city = {}
    for reg, (name, by) in table.items():
        if len(reg) != 2 or reg in SKIP:
            continue
        g = cdps.get(NEW_TOWNS[reg]) if reg in NEW_TOWNS else places.get(norm(name))
        if not g:
            print(f"AZ: city {reg} {name} not matched to a Census place")
            continue
        city[g] = (by["017"], by.get("062", 0.0))

    out = {}
    for z in ctx.zctas(STATE):
        g = county[ctx.county(z).geoid]
        f = 0.0
        p = ctx.place(z)
        if p is None:
            q = ctx.place(z, incorporated_only=False)
            p = q if q and q.geoid in city else None
        if p and p.geoid in city:
            dg, df = city[p.geoid]
            g, f = g + dg, df
        out[z] = (g, f)
    return out
