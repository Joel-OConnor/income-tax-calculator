"""Utah: combined sales and use tax rates by location in effect 2026-10-01 (Tax Commission).

Each row of the combined-rate table is a county's unincorporated area (code CC-000) or a city,
town or metro township (CC-CCC), with the total rate. The county number CC is alphabetical,
so the county FIPS is 49 + (2*CC - 1). A ZCTA mostly inside a municipality gets its row;
any other ZCTA gets its main county's unincorporated row, except that a Summit County ZCTA
mostly covered by Snyderville Basin communities gets the basin transit district row. Project-area
rows (MIDA, UIPA, ULA, HTRZ and similar zones) are ignored. Grocery food is 3.0% everywhere (the
table's footnote).
"""

import re

from ctx import TAX, norm, xlsx_rows

STATE = "UT"

SOURCES = {
    "ut-stc-2026q4": {
        "name": "Utah State Tax Commission, combined sales and use tax rates effective October 1, 2026",
        "url": "https://files.tax.utah.gov/tax/salestax/rate/26q4combined.xlsx",
    },
}

NOTES = [
    "Rates vary by city and county, from 6.35% to 9.55% in Park City, though no ZIP here is mostly inside Park City, so ZIP rates top out at 9.05% (Snyderville Basin). Grocery food is taxed at 3% everywhere.",
    "A ZIP mostly inside a city or metro township gets its rate; other ZIPs get the county's unincorporated rate. Small project areas (MIDA, UIPA, HTRZ) and the Cache Valley transit district's unincorporated area are left out.",
]

FILE = TAX / "UT_26q4combined.xlsx"
GROCERY = 3.0  # footnote: "The tax on food and food ingredients is 3.0% statewide" (1.75 + 1.0 + 0.25)
# Project-area and zone rows. Rows flagged (a) are not all project areas: Cache Valley Transit,
# Lincoln and Stansbury Park are (a) rows for unincorporated communities, so they are read.
SKIP = re.compile(
    r"^(MIDA|UIPA|ULA|HTRZ)\b|\bHTRZ\b|\bProject\b|^SLC Convention Hotel$|^Fairpark Dist$|^Point of the Mt Authority$",
    re.I,
)

# Rows for the part of a city that lies in another county: (row name, city) -> applies to a
# ZCTA in that city whose main county is the row's county.
PART = {
    "Santaquin South": "Santaquin",
    "Bluffdale South": "Bluffdale",
    "Draper City South": "Draper",
    "Park City East": "Park City",
}
# The Snyderville Basin transit district row (22-900) covers unincorporated Summit County in the
# basin. It applies to a Summit County ZCTA with no majority city when these basin CDPs together
# cover at least half its land (84098: Summit Park, Silver Summit, Snyderville, East Basin).
BASIN_ROW = "Snyderville Basin Tr Dist"
BASIN_CDPS = {"4970190", "4974095", "4969280", "4920850"}  # Snyderville, Summit Park, Silver Summit, East Basin
SUMMIT = "49043"
LEFT_OUT = {
    "Cache Valley Transit",        # unincorporated Cache County inside the transit district; no boundary
    "Lincoln",                     # Tooele County community with no 2020 Census place
    "Convention Centr Zone CCRZ",  # a few downtown Salt Lake City blocks
    "Erda City West",              # part of Erda at the county rate
    "Lake Point", "Lake Point Transit",  # incorporated after 2020, no Census place
    "Ogden Valley",                # incorporated after 2020, same rate as unincorporated Weber
}


def _rows():
    """[(location, 'CC-CCC', total %)] from the combined-rate sheet."""
    head = xlsx_rows(FILE, "Combined Rate")
    hdr = next(r for r in head if r and r[0] == "Location")
    total = hdr.index("Sales Rate")
    out = []
    for r in head:
        if not r or not isinstance(r[0], str) or not isinstance(r[2], str):
            continue
        if not re.fullmatch(r"\d\d-\d\d\d", r[2] or "") or r[total] is None:
            continue
        if SKIP.search(r[0].strip()):
            continue
        if r[0].strip() in LEFT_OUT:
            continue
        out.append((r[0].strip(), r[2], round(float(r[total]) * 100, 4)))
    return out


def sales(ctx):
    rows = _rows()
    county_rate = {}
    city = []  # (location, county fips, rate)
    names = ctx.county_names(STATE)
    for loc, code, pct in rows:
        cc, ccc = code.split("-")
        fips = f"49{2 * int(cc) - 1:03d}"
        if ccc == "000":
            if norm(names[fips]) != norm(loc):
                raise ValueError(f"UT: county code {code} {loc} is not {names[fips]}")
            county_rate[fips] = pct
        else:
            city.append((loc, fips, pct))
    if set(county_rate) != set(names):
        raise ValueError(f"UT: counties without a rate {sorted(set(names) - set(county_rate))}")

    by_place = {}
    for g, n in ctx.place_names(STATE, incorporated_only=False).items():
        by_place.setdefault(norm(n.replace(" metro township", "")), []).append((g, n))
    place_rate = {}   # place GEOID -> rate
    part_rate = {}    # (place GEOID, county fips) -> rate
    unmatched = []
    basin = None
    for loc, fips, pct in city:
        if loc == BASIN_ROW:
            if fips != SUMMIT:
                raise ValueError(f"UT: {loc} is not in Summit County")
            basin = pct
            continue
        key = norm(PART.get(loc) or loc)
        cands = by_place.get(key, [])
        inc = [g for g, n in cands if not n.endswith("CDP")]
        gs = inc or [g for g, _ in cands]
        if len(gs) != 1:
            unmatched.append((loc, [n for _, n in cands]))
            continue
        if loc in PART:
            part_rate[(gs[0], fips)] = pct
        else:
            place_rate[gs[0]] = pct
    if basin is None:
        raise ValueError("UT: no Snyderville Basin transit district row")
    names_all = ctx.place_names(STATE, incorporated_only=False)
    if not all(g in names_all for g in BASIN_CDPS):
        raise ValueError("UT: a Snyderville Basin CDP code is not in the Census place file")
    if unmatched:
        raise ValueError(f"UT: locations not matched to one Census place: {unmatched}")
    # Cedar Highlands (Iron County) has no row of its own in the 2026 table: county rate.
    missing = {g: n for g, n in ctx.place_names(STATE).items() if g not in place_rate and g != "4911435"}
    if missing:
        raise ValueError(f"UT: incorporated places without a rate: {missing}")

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p is None:
            # metro townships and towns incorporated after 2020 are CDPs in the Census files
            q = ctx.place(z, incorporated_only=False)
            p = q if q and q.geoid in place_rate else None
        if p and p.geoid not in place_rate:
            p = None
        c = ctx.county(z).geoid
        if p:
            g = part_rate.get((p.geoid, c), place_rate[p.geoid])
        elif c == SUMMIT and sum(a.weight for a in ctx.places(z) if a.geoid in BASIN_CDPS) >= 0.5:
            g = basin
        else:
            g = county_rate[c]
        out[z] = (g, GROCERY)
    return out
