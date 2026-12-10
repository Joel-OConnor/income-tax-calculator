"""Nebraska: 5.5% state rate plus city/village local option taxes and Dakota County's 0.5%.

Rates come from the SST rate file in the DOR's Q4 2026 rates-and-boundaries zip (jurisdiction
type 01 = city or village, keyed by Census place FIPS; type 00 = county). They match the DOR's
July 1, 2026 rate PDF row for row (270 cities and villages). Which rate a ZCTA gets comes from
the SST boundary file in the same zip: each address-range record names the taxing place (and
county 043 where Dakota County's tax applies), so a ZCTA takes the rate of most of its address
records. That puts a small-town ZIP inside its town's rate even when most of its land is farmland.
Address-range records are street segments, not homes, and country roads make many of them, so
when the leading rate has under 1.25 times the records of the runner-up the ZIP instead takes the
rate most of its residents pay, estimated from ACS 2024 population (`resident_by_rate` in nd.py).
That changes 37 near-tie ZIPs, 34 of them to their town's rate (68048 Plattsmouth: 1,280 rural vs 1,220 town
records, but most residents in town). ZIPs with no address records fall back to the place
covering most of the ZCTA's land.
Good Life Districts don't add to the rate and are ignored. Groceries are exempt.
No local income taxes.
"""

from __future__ import annotations

import csv
import io
import zipfile
from collections import Counter, defaultdict

from ctx import TAX
from states.nd import resident_by_rate

NEAR_TIE = 1.25

STATE = "NE"
ON = "20261001"
ZIP = TAX / "NE_TaxData_2026Q4.zip"
RATES = "NETaxData_2026Q4/NER2026Q4SEP09_WITH_HEADER.csv"
BOUNDS = "NETaxData_2026Q4/NEB2026Q4SEP09_WITH_HEADER.csv"

SOURCES = {
    "ne-dor-taxdata-2026q4": {
        "name": "Nebraska Department of Revenue, rates and boundaries files, 4th quarter 2026",
        "url": "https://revenue.nebraska.gov/sites/default/files/doc/NETaxData_2026Q4.zip",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to break near ties in the boundary file",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "ne-dor-rates-2026-07": {
        "name": "Nebraska Department of Revenue, local sales and use tax rates effective July 1, 2026",
        "url": "https://revenue.nebraska.gov/sites/default/files/doc/tax-forms/2026/salestax/slstax_rates_07-01-2026.pdf",
    },
}

NOTES = [
    "Rates are the 5.5% state tax plus a city or village tax of 0.5% to 2% inside town limits (Omaha 7%, Lincoln 7.25%). Dakota County adds 0.5% outside its taxing towns.",
    "Each ZIP takes the rate covering most of its street addresses in the state's boundary file, or, when that's close, where most of its residents live (estimated from Census population). Groceries are exempt.",
]


def _rates():
    with zipfile.ZipFile(ZIP) as zf:
        text = zf.read(RATES).decode("utf-8-sig")
    state, county, city = None, {}, {}
    for r in csv.reader(text.splitlines()):
        if r[0] != "31" or not (r[7] <= ON <= r[8]):
            continue
        pct = round(float(r[3]) * 100, 4)
        if r[1] == "45":
            state = pct
        elif r[1] == "00":
            county[r[2]] = pct
        elif r[1] == "01":
            city[r[2]] = pct
    return state, county, city


def sales(ctx):
    state, county, city = _rates()
    assert state == 5.5 and county == {"043": 0.5} and len(city) == 270, (state, county, len(city))
    places = ctx.place_names(STATE)
    unmatched = [c for c in city if "31" + c not in places]
    if unmatched:
        raise ValueError(f"NE: city FIPS not Census places: {unmatched}")

    def rate(place: str, cty: str) -> float:
        return state + city.get(place, 0.0) + (county.get(cty, 0.0) if place not in city else 0.0)

    weight: dict[str, Counter] = defaultdict(Counter)
    fallback: dict[str, Counter] = defaultdict(Counter)
    with zipfile.ZipFile(ZIP) as zf:
        f = io.TextIOWrapper(zf.open(BOUNDS), encoding="utf-8-sig")
        rd = csv.reader(f)
        i = {k: n for n, k in enumerate(next(rd))}
        for r in rd:
            if not (r[1] <= ON <= r[2]):
                continue
            pct = rate(r[i["FIPSPlaceCodeMunicipalityNumber"]], r[i["FIPSCountyCode"]])
            if r[0] == "A":
                weight[r[i["ZipCode"]]][pct] += 1
            else:  # ZIP+4 and 5-digit ZIP records, used only when a ZIP has no address records
                fallback[r[i["ZipCodeLow"]]][pct] += 1

    def rate_of(cty: str, place: str | None):
        return (round(rate(place[2:] if place else "", cty[2:]), 4), 0.0)

    out = {}
    for z in ctx.zctas(STATE):
        w = weight.get(z) or fallback.get(z)
        if w:
            top = w.most_common(2)
            g = top[0][0]
            if len(top) > 1 and top[0][1] < NEAR_TIE * top[1][1]:
                g = resident_by_rate(ctx, STATE, z, rate_of, (g, 0.0))[0]
        else:
            p = ctx.place(z)
            g = rate(p.geoid[2:] if p else "", ctx.county(z).geoid[2:])
        out[z] = (g, 0.0)
    return out
