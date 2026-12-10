"""Oklahoma: 4.5% state rate plus county and city sales taxes, which stack.

Rates come from the Oklahoma Tax Commission's current city/county rate file (sales tax rows,
"STS"). Each row has the current rate and two previous rates with their effective and
expiration dates; the rate in effect on 2026-10-01 is used (so Hominy, Burns Flat and Ottawa
County keep their 2026 rates until their January 2027 changes). COPO codes are county number
(01-77, alphabetical) followed by a two-digit city code; 88 is the county's own tax and 99 a TIF
code. County names are matched to FIPS by name. City names (with any "- X COUNTY" suffix dropped
for cities in several counties) are matched to Census incorporated places; a city's rate is taken
from its row for the county its residents in the ZCTA live in, or its first row when that county
has none. Hochatown
and Cleora are CDPs in the 2020 Census and are matched to those CDPs. Citizen Potawatomi Nation codes and
towns too new for the 2020 Census (Selah, Vernon, Lone Chimney) aren't placed.

Matching ZCTAs: a ZCTA takes the rate (county + city) most of its residents pay, estimated from
ACS 2024 population (`resident_by_rate` and `resident_estimate` in nd.py). OK city
ZIPs reach far into the countryside (Lawton is 16% of 73501's land), and big cities' rural
fringes outweigh suburbs by land (Oklahoma City holds 62% of Edmond's 73013), so the land rule
dropped or misplaced city taxes. Where nobody is estimated to live, the land rule decides: the
city tax when the city covers most of the land, and the main county's tax.
Food for home consumption is exempt from the state tax since 2024-08-29 (HB 1955) but city and
county taxes still apply. The file shows rates rounded to 0.01 point (4.13% for Oklahoma City's
4.125%), so combined rates can be off by up to about 0.01. No local income taxes.
"""

from __future__ import annotations

import re
from collections import defaultdict
from datetime import date

from ctx import TAX, csv_rows, norm
from states.nd import resident_by_rate

STATE = "OK"
ON = date(2026, 10, 1)

SOURCES = {
    "ok-otc-rates-current": {
        "name": "Oklahoma Tax Commission, current city and county sales and use tax rates (CSV)",
        "url": "https://oklahoma.gov/content/dam/ok/en/tax/documents/resources/publications/businesses/csv-excel-rates/Currentcsv.csv",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which city and county most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "ok-otc-sales": {
        "name": "Oklahoma Tax Commission, sales and use tax (4.5% state rate; groceries exempt from state tax)",
        "url": "https://oklahoma.gov/tax/businesses/sales-use-tax.html",
    },
}

NOTES = [
    "Rates are the 4.5% state tax plus a county tax (none in Oklahoma County, up to 4%) and a city tax (usually 3% to 5%) inside city limits. Oklahoma City shows 8.63% and Tulsa 8.52% because the state's file rounds rates to 0.01 point, so rates can be off by about 0.01.",
    "A ZIP gets the city tax of the city most of its residents live in (estimated from Census population), so people on the other side of a city line in the same ZIP pay a different rate (3% to 5% less outside the city).",
    "Groceries are exempt from the state tax but still pay city and county tax. Tribal taxes aren't included.",
]

# Rate-file names that differ from 2020 Census place names.
ALIASES = {"pryor": "pryorcreek", "cordell": "newcordell", "tullahasse": "tullahassee"}
CDP_MATCH = {"hochatown", "cleora"}  # taxing towns that were CDPs in the 2020 Census
SKIP = re.compile(r"^(CPN\b|SELAH$|VERNON$|LONE CHIMNEY$)")


def _date(s: str) -> date | None:
    try:
        m, d, y = map(int, s.split("/"))
        return date(y, m, d)
    except ValueError:
        return None  # 00/00/00 (open) or a garbled field


def _rate_on(r: list[str]) -> float:
    for k in (3, 6, 9):
        b, e = _date(r[k + 1]), _date(r[k + 2])
        if (b is None or b <= ON) and (e is None or ON <= e):
            return float(r[k].rstrip("%"))
    raise ValueError(f"OK: no rate in effect for {r[:3]}")


def _city_name(name: str) -> str:
    name = re.sub(r"\s*-\s*[A-Z .]+(COUNTY|COUNT|COUN|CO\.?|C)$", "", name.strip())
    return name.split(" - ")[0].replace("#", "").replace("*", "").strip()


def sales(ctx):
    rows = [r for r in csv_rows(TAX / "OK_Currentcsv.csv") if r and r[0] == "STS"]
    state = next(_rate_on(r) for r in rows if r[1] == "9999")
    assert state == 4.5, state

    by_county_name = ctx.county_by_name(STATE)
    county_of_num, county_rate = {}, {}
    for r in rows:
        c = int(r[1])
        if c >= 100 and c % 100 == 88:
            g = by_county_name.get(norm(r[2]))
            if not g:
                raise ValueError(f"OK: county {r[2]!r} not matched")
            county_of_num[c // 100] = g
            county_rate[g] = _rate_on(r)
    assert len(county_of_num) == 77

    names = defaultdict(list)
    for g, n in ctx.place_names(STATE).items():
        names[norm(n)].append(g)
    cdps = {norm(n): g for g, n in ctx.place_names(STATE, incorporated_only=False).items()}
    city: dict[str, dict[str, float]] = defaultdict(dict)  # place -> {county FIPS: rate}
    unmatched = []
    for r in rows:
        c = int(r[1])
        if c < 100 or c % 100 in (88, 99) or c == 9999:
            continue
        rate = _rate_on(r)
        nm = _city_name(r[2])
        key = ALIASES.get(norm(nm), norm(nm))
        gs = names.get(key, [])
        if not gs and key in CDP_MATCH:
            gs = [cdps[key]]
        if len(gs) != 1:
            if rate > 0 and not SKIP.match(nm):
                unmatched.append((r[1], r[2], rate))
            continue
        city[gs[0]].setdefault(county_of_num[c // 100], rate)
    if unmatched:
        raise ValueError(f"OK: taxing cities not matched: {unmatched}")

    def rate_of(cty: str, place: str | None):
        local = county_rate.get(cty, 0.0)
        if place in city:
            rates = city[place]
            local += rates.get(cty, next(iter(rates.values())))
        return (round(state + local, 4), round(local, 4))

    taxing_cdps = {g for g in city if g not in ctx.place_names(STATE)}
    out = {}
    for z in ctx.zctas(STATE):
        cty = ctx.county(z).geoid
        p = ctx.place(z)
        if p is None:
            q = ctx.place(z, incorporated_only=False)
            p = q if q and q.geoid in city else None
        land = rate_of(cty, p.geoid if p else None)
        out[z] = resident_by_rate(ctx, STATE, z, rate_of, land, taxing_cdps)
    return out
