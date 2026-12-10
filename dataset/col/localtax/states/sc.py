"""South Carolina: SCDOR's ST-575 (Rev. 2/5/26, includes Williamsburg's 2026-05-01 capital projects
tax) lists the combined rate and the unprepared-food rate for every municipality, split by county
for towns in more than one county, plus an "Unincorporated" row for each county.

A ZCTA takes the row for the incorporated town covering most of its land, in the ZCTA's main
county; otherwise its main county's Unincorporated row. That picks up Myrtle Beach's tourism tax,
which applies only inside city limits.

Groceries: unprepared food is exempt from the 6% state tax, and the chart's "Total Tax Rate
Unprepared Foods" column gives the local taxes that still apply (0% to 2%). Locally collected
hospitality taxes and the Catawba reservation's rates aren't in the chart. No local income taxes.
"""

import re

from ctx import TAX, norm, pdf_text

STATE = "SC"

SOURCES = {
    "sc-dor-st575": {
        "name": "SCDOR, ST-575 South Carolina sales tax rate by municipality (Rev. 2/5/26)",
        "url": "https://dor.sc.gov/sites/dor/files/forms/ST575.pdf",
    },
}

NOTES = [
    "6% state tax plus 0% to 3% of county taxes, so 6% to 9%. Myrtle Beach adds 1% inside city limits.",
    "Groceries are exempt from the state tax but pay some local taxes, 0% to 2% depending on the county and town.",
    "Locally collected hospitality taxes on prepared food aren't included.",
]

ROW = re.compile(
    r"^\s*(\*\s*)?(\S(?:.*?\S)?)\s{2,}([A-Z][A-Za-z]+)\s{2,}(.+?)\s+(\d+)%\s+(\d+)%\s+(\d+)%"
)


def chart() -> list[tuple[str, str, float, float]]:
    """[(municipality or 'Unincorporated', county, general %, unprepared food %)]."""
    rows = []
    for line in pdf_text(TAX / "SC_ST575.pdf").splitlines():
        m = ROW.match(line)
        if m:
            rows.append((m.group(2), m.group(3), float(m.group(5)), float(m.group(7))))
    return rows


def tables(ctx):
    """({county FIPS: (general, food)} for unincorporated areas,
    {(place GEOID, county FIPS): (general, food)}, {place GEOID: [(general, food), ...]})."""
    counties = ctx.county_by_name(STATE)
    places: dict[str, list[str]] = {}
    for g, n in ctx.place_names(STATE).items():
        places.setdefault(norm(n), []).append(g)
    uninc, city, by_place, missed = {}, {}, {}, []
    for muni, county, gen, food in chart():
        c = counties.get(norm(county))
        if c is None:
            missed.append(("county", county))
            continue
        if muni == "Unincorporated":
            uninc[c] = (gen, food)
            continue
        gs = places.get(norm(muni), [])
        if len(gs) != 1:
            missed.append((muni, county, gs))
            continue
        city[(gs[0], c)] = (gen, food)
        by_place.setdefault(gs[0], []).append((gen, food))
    if missed:
        raise ValueError(f"SC: unmatched ST-575 rows {missed}")
    if len(uninc) != 46:
        raise ValueError(f"SC: {len(uninc)} Unincorporated rows, want 46")
    return uninc, city, by_place


def sales(ctx):
    uninc, city, by_place = tables(ctx)
    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        p = ctx.place(z)
        if p is None:
            out[z] = uninc[c]
        elif (p.geoid, c) in city:
            out[z] = city[(p.geoid, c)]
        elif p.geoid in by_place and len(set(by_place[p.geoid])) == 1:
            out[z] = by_place[p.geoid][0]  # town listed only for another county, same rate there
        else:
            raise ValueError(f"SC: {z} in {p.name} ({c}) has no ST-575 row")
    return out
