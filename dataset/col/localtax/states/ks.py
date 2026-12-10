"""Kansas sales tax from KDOR Pub. 1700 (rates effective 2026-10-01).

Each city and county is one row with its combined rate for general sales and for qualifying food
(the state rate on food is 0 from 2025-01-01; city and county taxes still apply). County taxes
apply inside cities, so a city row's total already includes its county. A city in two counties has
one row per county part, e.g. "Bonner Springs (Johnson County)". The jurisdiction code is the
city's 3 letters plus the county's 2-letter abbreviation (CO marks a county's own row).

Special district rows (CID, TDD, STAR bond districts on specific retail addresses) are left out
by name. The "Special Districts" column can't be used for this: it also marks some plain city and
county rows (Topeka, Haysville, Harper County, Kearny County).
"""

import re
from collections import Counter, defaultdict

from ctx import TAX, norm, xlsx_rows

STATE = "KS"

SOURCES = {
    "ks-pub1700": {
        "name": "Kansas DOR, Pub. 1700 sales and use tax jurisdiction codes and rates (effective 2026-10-01)",
        "url": "https://ksrevenue.gov/pdf/pub17001026.xlsx",
    },
}

NOTES = [
    "Rates are KDOR's combined state, county and city rates for 2026-10-01.",
    "The state tax on groceries ended in 2025, but city and county sales taxes still apply to them.",
    "Community improvement and transportation district taxes on specific shopping areas are left out.",
]

SPECIAL = re.compile(r"\b(CID|TDD|STAR|Bond|District|Intermodal|Fairgrounds)\b", re.I)

# Pub. 1700 spellings that differ from the 2020 Census place name.
ALIASES = {}


def _rows():
    rows = xlsx_rows(TAX / "KS_pub1700_2026-10.xlsx", "Sales Tax Rates")
    head = next(i for i, r in enumerate(rows) if r[2] == "Business Location and Delivery Sales")
    out = []
    for r in rows[head + 1:]:
        name, code = (r[0] or "").strip(), (r[2] or "").strip()
        if not name or not code or SPECIAL.search(name) or not re.fullmatch(r"[A-Z]{2}", code[3:]):
            continue
        if r[6] and r[6].strftime("%Y%m%d") > "20261001":
            raise ValueError(f"KS: {name} effective {r[6]}")
        if abs(r[3] - r[12]) > 1e-9 or abs(r[5] - r[13]) > 1e-9:
            raise ValueError(f"KS: {name} totals disagree")
        out.append((name, code, round(r[3] * 100, 4), round(r[5] * 100, 4)))
    return out


def sales(ctx):
    rows = _rows()
    cby = ctx.county_by_name(STATE)
    counties = {}  # county FIPS -> (general, food)
    cities = []  # (norm name, 2-letter county code, general, food)
    for name, code, g, f in rows:
        if code[3:] == "CO" and name.endswith("County"):
            fips = cby.get(norm(name))
            if not fips:
                raise ValueError(f"KS: county {name!r} not matched")
            counties[fips] = (g, f)
        else:
            base = re.sub(r"\s*\(.*\)\s*$", "", name)
            cities.append((norm(ALIASES.get(base, base)), code[3:], g, f))
    if len(counties) != 105:
        raise ValueError(f"KS: {len(counties)} counties")

    # The 2-letter county abbreviations: from "(X County)" in city names, then by the counties
    # where each city's ZCTAs lie.
    code_county = {}
    for name, code, g, f in rows:
        m = re.search(r"\((.*) County\)", name)
        if m:
            code_county[code[3:]] = cby[norm(m.group(1))]
    places = defaultdict(list)
    for g, n in ctx.place_names(STATE).items():
        places[norm(n)].append(g)
    votes = defaultdict(Counter)
    zc_by_place = defaultdict(list)
    for z in ctx.zctas(STATE):
        for a in ctx.places(z):
            zc_by_place[a.geoid].append(z)
    for key, cc, g, f in cities:
        for pg in places.get(key, []):
            for z in zc_by_place[pg]:
                for c in ctx.counties(z):
                    votes[cc][c.geoid] += c.share
    for cc, v in votes.items():
        if cc not in code_county:
            code_county[cc] = v.most_common(1)[0][0]
    if len(set(code_county.values())) != len(code_county):
        dup = Counter(code_county.values())
        raise ValueError(f"KS: county codes collide {[(k, v) for k, v in code_county.items() if dup[v] > 1]}")

    city_rate = {}
    for key, cc, g, f in cities:
        if cc not in code_county:
            raise ValueError(f"KS: no county for code {cc} ({key})")
        city_rate[(code_county[cc], key)] = (g, f)

    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        rate = counties[c]
        p = ctx.place(z)
        if p:
            k = norm(p.name)
            hit = city_rate.get((c, k)) or next(
                (city_rate[(a.geoid, k)] for a in ctx.counties(z) if (a.geoid, k) in city_rate), None)
            if hit:
                rate = hit
        out[z] = rate
    return out


if __name__ == "__main__":
    import sys
    from pathlib import Path

    sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
    from ctx import Ctx

    ctx = Ctx()
    rows = _rows()
    keys = {norm(re.sub(r"\s*\(.*\)\s*$", "", n)) for n, c, g, f in rows}
    pn = {norm(n): n for n in ctx.place_names(STATE).values()}
    print("Pub 1700 cities with no Census place:", sorted(k for k in keys if k not in pn and not k.endswith("county")))
    print("Census places with no Pub 1700 row:", sorted(n for k, n in pn.items() if k not in keys))
