"""North Dakota: 5% state rate plus city and county sales, use and gross receipts taxes.

Rates come from the Tax Commissioner's Q4 2026 SST-format rate file (type 01 = city keyed by
Census place FIPS, type 00 = county), filtered to rows in effect 2026-10-01. They match the
October 1, 2026 FIPS code list (151 taxing cities, 8 taxing counties). County taxes apply
countywide and stack on city taxes (Bismarck 5 + 2 + 1 = 8%).

Matching ZCTAs: a ZCTA takes the rate most of its residents pay, not the one covering most of its
land. ND city ZIPs reach far into farmland (Bismarck is 8% of 58503's land but about 3/4 of its
residents), so the land rule left the city tax off nearly every city ZIP. Residents are
estimated by `resident_estimate` below (shared with sd.py and ok.py) from ACS 2024 population
(B01003): each place's residents by county subdivision part, each subdivision's residents
outside places, and each ZCTA's total. It follows ny.py's estimate, copied here so these states
don't change when ny.py does. Where nobody is estimated to live, the land rule decides: the
city tax when the city covers most of the land.
Per-sale maximum tax caps aren't modeled. Groceries are exempt from state and local tax.
No local income taxes.
"""

from __future__ import annotations

import functools
from collections import defaultdict

from ctx import FIPS_OF, GEO, RAW, TAX, sst_rates

ACS = GEO / "acsdt5y2024-b01003.dat"

STATE = "ND"

SOURCES = {
    "nd-tax-rate-file-2026q4": {
        "name": "North Dakota Office of State Tax Commissioner, Q4 2026 rate file",
        "url": "https://www.tax.nd.gov/sites/default/files/documents/Sales%20and%20Use/q4-2026-rate-file.csv",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell whether most of a ZIP's residents live inside a city",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "nd-tax-fips-2026-10": {
        "name": "North Dakota Office of State Tax Commissioner, FIPS codes and local rates, October 1, 2026",
        "url": "https://www.tax.nd.gov/sites/default/files/documents/forms/business/sales-use/local-jurisdiction-rates/2026-jurisdiction/fips-codes-10-2026.pdf",
    },
}

NOTES = [
    "Rates are the 5% state tax plus city taxes (1% to 3.5%) inside city limits and county taxes (0.5% to 1%) in eight counties, which stack on city taxes. Fargo is 7.75% and Bismarck 8%.",
    "A ZIP gets the city tax when most of its residents live inside the city (estimated from Census population), so homes outside city limits in a city ZIP pay 1% to 3.5% less than shown, and town residents in a mostly rural ZIP pay more.",
    "Many cities cap the local tax per purchase, which only matters for big-ticket items and isn't modeled. Groceries are exempt.",
]


@functools.lru_cache(maxsize=None)
def _tables(st: str):
    """ACS 2024 residents and 2020 land for one state: place land, place residents by county
    subdivision, each subdivision's density outside places, and each ZCTA's (land, residents)."""
    fips = FIPS_OF[st]

    def land(path, kind):
        out, zland = {}, {}
        with open(path, encoding="utf-8-sig") as f:
            head = f.readline().rstrip("\n").split("|")
            i = {h: n for n, h in enumerate(head)}
            for line in f:
                p = line.rstrip("\n").split("|")
                g = p[i[f"GEOID_{kind}_20"]]
                if g.startswith(fips):
                    out[g] = int(p[i[f"AREALAND_{kind}_20"]] or 0)
                    if p[i["GEOID_ZCTA5_20"]]:
                        zland[p[i["GEOID_ZCTA5_20"]]] = int(p[i["AREALAND_ZCTA5_20"]] or 0)
        return out, zland

    sub_land, zland = land(GEO / "tab20_zcta520_cousub20_natl.txt", "COUSUB")
    place_land, _ = land(RAW / "tab20_zcta520_place20_natl.txt", "PLACE")
    rest: dict[str, int] = defaultdict(int)
    in_place: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    zpop: dict[str, int] = {}
    with open(ACS) as f:
        for line in f:
            if line.startswith("0700000US" + fips):
                g, e, _ = line.split("|")
                sub, place = g[9:19], g[19:]
                if place == "99999":
                    rest[sub] += int(e)
                else:
                    in_place[fips + place][sub] += int(e)
            elif line.startswith("860Z200US"):
                g, e, _ = line.split("|")
                zpop[g[9:]] = int(e)
    place_pop = {p: sum(by.values()) for p, by in in_place.items()}
    placed = defaultdict(float)  # a place's land, split across subdivisions by its residents
    for p, by in in_place.items():
        for sub, n in by.items():
            if place_pop[p]:
                placed[sub] += place_land.get(p, 0) * n / place_pop[p]
    rest_density = {s: rest[s] / max(a - placed[s], 0.02 * a, 1) for s, a in sub_land.items()}
    return place_land, in_place, place_pop, rest_density, {z: (a, zpop.get(z, 0)) for z, a in zland.items()}


def resident_estimate(ctx, st: str, z: str):
    """Estimated residents of z: ({(county subdivision, place GEOID): people}, {subdivision:
    people outside places}).

    Each place's ACS residents are spread evenly over its land. Each subdivision's residents
    outside places are spread by its density there, then scaled (0.25x to 4x) so z's total
    matches its ACS population. When the places alone come to more than z's population (a big
    city's thinly settled fringe counted at the city's average density), the places with most
    of their land outside z are scaled down first, since a place mostly inside z is counted
    almost exactly."""
    place_land, in_place, place_pop, rest_density, ztot = _tables(st)
    zland, zpop = ztot.get(z, (0, 0))
    fips = FIPS_OF[st]
    subs = {a.geoid: a.share for a in ctx.cousubs(z) if a.geoid.startswith(fips)}
    parts: dict[tuple, float] = defaultdict(float)
    inside: dict[str, float] = {}  # place -> share of the place's own land inside z
    placed: dict[str, float] = defaultdict(float)
    for p in ctx.places(z):
        if p.geoid not in in_place or not place_land.get(p.geoid):
            continue
        inside[p.geoid] = p.share * zland / place_land[p.geoid]
        n = place_pop[p.geoid] * inside[p.geoid]
        cs = {s: k * subs[s] for s, k in in_place[p.geoid].items() if subs.get(s, 0) > 0} or dict(in_place[p.geoid])
        total = sum(cs.values()) or 1
        for s, w in cs.items():
            placed[s] += p.share * w / total
            parts[(s, p.geoid)] += n * w / total
    rest = {s: max(0.0, share - placed[s]) * rest_density.get(s, 0) * zland for s, share in subs.items()}
    if zpop:
        whole = sum(v for (_, p), v in parts.items() if inside[p] >= 0.5)
        partial = sum(v for (_, p), v in parts.items() if inside[p] < 0.5)
        if whole + partial > zpop:
            k = max(0.0, zpop - whole) / partial if partial else 0.0
            k2 = min(1.0, zpop / whole) if whole else 1.0
            parts = {key: v * (k if inside[key[1]] < 0.5 else k2) for key, v in parts.items()}
        left, rest_total = zpop - sum(parts.values()), sum(rest.values())
        if rest_total:
            scale = max(0.25, min(4.0, left / rest_total))
            rest = {s: v * scale for s, v in rest.items()}
    return dict(parts), rest


def resident_by_rate(ctx, st: str, z: str, rate_of, land_rate, extra_places=()):
    """The rate most of z's estimated residents pay, or `land_rate` when nobody is estimated.

    `rate_of(county FIPS, place GEOID or None)` gives a zone's rate. Residents of CDPs (other
    than `extra_places`, CDPs that a city's tax covers) and outside places pay their county's
    unincorporated rate."""
    incorporated = set(ctx.place_names(st)) | set(extra_places)
    parts, rest = resident_estimate(ctx, st, z)
    weights: dict = defaultdict(float)
    for (sub, place), w in parts.items():
        weights[rate_of(sub[:5], place if place in incorporated else None)] += w
    for sub, w in rest.items():
        weights[rate_of(sub[:5], None)] += w
    weights = {k: v for k, v in weights.items() if v > 0}
    return max(weights, key=weights.get) if weights else land_rate


def sales(ctx):
    rows = sst_rates(TAX / "ND_q4-2026-rate-file.csv")
    state = next(r["general"] for r in rows if r["type"] == "45") * 100
    city = {"38" + r["code"]: r["general"] * 100 for r in rows if r["type"] == "01" and r["general"] > 0}
    county = {"38" + r["code"]: r["general"] * 100 for r in rows if r["type"] == "00" and r["general"] > 0}
    assert state == 5.0 and len(city) == 151 and len(county) == 8, (state, len(city), len(county))
    places = ctx.place_names(STATE)
    unmatched = [g for g in city if g not in places]
    if unmatched:
        raise ValueError(f"ND: city FIPS not Census places: {unmatched}")
    def rate_of(cty: str, place: str | None):
        return (round(state + county.get(cty, 0.0) + city.get(place, 0.0), 4), 0.0)

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        land = rate_of(ctx.county(z).geoid, p.geoid if p else None)
        out[z] = resident_by_rate(ctx, STATE, z, rate_of, land)
    return out
