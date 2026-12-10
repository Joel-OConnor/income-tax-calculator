"""California: CDTFA city and county sales tax rates in effect 2026-10-01. No local income tax.

A city row's rate already includes the state, county and every district tax that applies in the
city. A ZCTA mostly inside an incorporated city gets the city rate; any other ZCTA gets its main
county's rate (the "County Unincorporated Area" row where CDTFA lists one). Groceries are exempt
from state and all local taxes.
"""

from ctx import GEO, TAX, norm, xlsx_rows

STATE = "CA"

SOURCES = {
    "ca-cdtfa-2026q4": {
        "name": "CDTFA, California city and county sales and use tax rates effective October 1, 2026",
        "url": "https://www.cdtfa.ca.gov/taxes-and-fees/SalesTaxRates10-1-26.xlsx",
    },
    "census-acs-b01003": {
        "name": "Census Bureau, ACS 2020-2024 5-year table B01003 (total population), used to place Mountain House",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
}

NOTES = [
    "Rates vary by city and county, from 7.25% to 11.75%. Groceries are exempt.",
    "A ZIP mostly inside a city gets that city's rate; other ZIPs get the county's unincorporated rate. A few district taxes that cover only part of a city or county are smoothed over.",
]

FILE = TAX / "CA_SalesTaxRates10-1-26.xlsx"

# CDTFA names whose Census 2020 place name differs. Mountain House incorporated in 2024, so the
# 2020 Census still has it as a CDP. Its only ZCTA, 95391, is mostly empty Alameda County hills by
# land (the CDP is 17% of the land), but ACS puts nearly all of the ZCTA's people in the CDP, so the
# city rate applies to any ZCTA where the CDP holds at least half the population (see _pop_share).
ALIAS = {
    "angelscamp": "0602112",   # Angels city
    "pasorobles": "0622300",   # El Paso de Robles (Paso Robles) city
    "ventura": "0665042",      # San Buenaventura (Ventura) city
    "mountainhouse": "0649582",  # Mountain House CDP
}


def _rates():
    """({norm(city): rate%}, {norm(county): rate%}) from the CDTFA file."""
    cities, counties = {}, {}
    for r in xlsx_rows(FILE):
        loc, rate, county, kind = (r + [None] * 4)[:4]
        if kind not in ("City", "County") or rate is None:
            continue
        pct = round(float(rate) * 100, 4)
        if kind == "City":
            cities[norm(loc)] = (pct, county)
        else:
            # "Kern County" (no rate) or "Kern County Unincorporated Area"
            counties[norm(county)] = pct
    return cities, counties


ACS = GEO / "acsdt5y2024-b01003.dat"


def _pop_share(ctx, z, place):
    """Share of ZCTA z's ACS population living in `place`, for a place that lies in only this ZCTA."""
    if [y for y in ctx.zctas(STATE) if any(a.geoid == place for a in ctx.places(y))] != [z]:
        raise ValueError(f"CA: place {place} is not inside ZCTA {z} alone")
    want = {f"860Z200US{z}": "z", f"1600000US{place}": "p"}
    pop = {}
    with open(ACS) as f:
        for line in f:
            k = line.split("|", 1)[0]
            if k in want:
                pop[want[k]] = int(line.split("|")[1])
    return pop["p"] / pop["z"]


def sales(ctx):
    cities, counties = _rates()
    by_county = ctx.county_by_name(STATE)
    county_rate = {}
    for k, pct in counties.items():
        if k not in by_county:
            raise ValueError(f"CA: county {k} not matched")
        county_rate[by_county[k]] = pct
    missing = set(ctx.county_names(STATE)) - set(county_rate)
    if missing:
        raise ValueError(f"CA: counties without a rate {sorted(missing)}")

    place_rate = {}
    places = ctx.place_names(STATE)
    by_place = {}
    for g, n in places.items():
        by_place.setdefault(norm(n), []).append(g)
    unmatched = []
    for k, (pct, county) in cities.items():
        gs = [ALIAS[k]] if k in ALIAS else by_place.get(k)
        if not gs:
            unmatched.append(k)
            continue
        if len(gs) > 1:
            raise ValueError(f"CA: {k} matches several places {gs}")
        place_rate[gs[0]] = pct
    if unmatched:
        raise ValueError(f"CA: CDTFA cities not matched to a Census place: {unmatched}")
    no_rate = {g: n for g, n in places.items() if g not in place_rate}
    if no_rate:
        raise ValueError(f"CA: incorporated places without a CDTFA row: {no_rate}")

    mh = ALIAS["mountainhouse"]
    mh_zctas = [z for z in ctx.zctas(STATE) if any(a.geoid == mh for a in ctx.places(z))]
    mh_zctas = {z for z in mh_zctas if _pop_share(ctx, z, mh) >= 0.5}
    if not mh_zctas:
        raise ValueError("CA: Mountain House matches no ZCTA")
    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p is None and z in mh_zctas:
            g = place_rate[mh]
        else:
            g = place_rate[p.geoid] if p else county_rate[ctx.county(z).geoid]
        out[z] = (g, 0.0)
    return out
