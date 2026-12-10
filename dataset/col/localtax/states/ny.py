"""New York: combined state + county (+ city) sales tax from Publication 718, and the New York
City and Yonkers resident income taxes.

Sales tax: Pub 718 lists each county's combined rate, New York City's (its five counties), and
the cities inside a county that levy their own. Towns and villages can't levy sales tax.
Every listed city charges its county's combined rate except Yonkers (8 7/8 vs 8 3/8).
Food for home consumption is exempt from state and local tax.

Matching ZCTAs: a ZCTA that crosses a county (or Yonkers) line takes the rate and local income
tax that most of its residents pay, not the ones covering most of its land. Residents are
estimated with `resident_estimate` below from the ACS 2024 5-year population (B01003) of each
place and of each town's area outside places, spread evenly over that area's land, with the
rural part scaled so the ZIP's total matches its ACS population. This fixes ZIPs like 11735 Farmingdale, which is 54% Suffolk by land
(mostly Republic Airport and industrial East Farmingdale) but mostly Nassau by residents.
The land rule still decides near ties (under 1.15 to 1) and ZIPs with no estimated residents.

Income tax: NYC residents pay city tax on NY taxable income (the state base) at 3.078% to
3.876%. Yonkers residents pay a 16.75% surcharge on their net NY State tax. The NYC household
and school tax credits, the NYC income tax elimination credit, and the refundable credits that
come off the Yonkers base aren't modeled. Nonresidents' Yonkers earnings tax doesn't apply to
someone who lives there.
"""

import functools
import re
from collections import defaultdict

from ctx import FIPS_OF, GEO, RAW, TAX, norm, pdf_text

STATE = "NY"

SOURCES = {
    "ny-pub718": {
        "name": "NYS Department of Taxation and Finance, Publication 718, sales and use tax rates by jurisdiction (effective March 1, 2025)",
        "url": "https://www.tax.ny.gov/pdf/publications/sales/pub718.pdf",
    },
    "ny-it201i-2025": {
        "name": "NYS Department of Taxation and Finance, Instructions for Form IT-201 (2025): NYC tax rate schedule (page 41) and Yonkers worksheet (page 17)",
        "url": "https://www.tax.ny.gov/pdf/2025/inc/it201i_2025.pdf",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which side of a county or city line most of a ZIP's residents live on",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
}

NOTES = [
    "Rates are set by county (7% to 8.75%), 8.875% in New York City and Yonkers. Groceries are exempt.",
    "New York City residents pay city income tax of 3.078% to 3.876% of NY taxable income, and Yonkers residents add 16.75% of their NY State tax.",
    "NYC's household, school tax and income tax elimination credits aren't modeled, so city tax for low incomes is a bit high.",
    "A ZIP that crosses a county line gets the rate where most of its residents live (estimated from Census population), so a few border ZIPs can be off for people on the other side.",
]

PUB718 = TAX / "NY_pub718.pdf"
IT201I = TAX / "NY_it201i_2025.pdf"

NYC_COUNTIES = {"36005", "36047", "36061", "36081", "36085"}  # Bronx, Kings, New York, Queens, Richmond
NYC_PLACE = "3651000"
YONKERS = "3684000"

FRACTIONS = {"": 0, "¼": 0.25, "½": 0.5, "¾": 0.75, "⅛": 0.125, "⅜": 0.375, "⅝": 0.625, "⅞": 0.875}
ENTRY = re.compile(
    r"\*?([A-Z][A-Za-z.]*(?: [A-Za-z.]+)*(?: \((?:city|[A-Z][a-z ]+)\))?)(?: – except)?\s+(\d{1,2})([¼½¾⅛⅜⅝⅞]?)\s+(\d{4})\b"
)

# NYC resident tax rate schedule, IT-201-I (2025) page 41. Unchanged for 2026: the 2026 NYC
# withholding tables and the FY2027 state budget left the city rates alone.
NYC_BRACKETS = {
    "mfj": [[0, 0.03078], [21600, 0.03762], [45000, 0.03819], [90000, 0.03876]],
    "single": [[0, 0.03078], [12000, 0.03762], [25000, 0.03819], [50000, 0.03876]],
    "hoh": [[0, 0.03078], [14400, 0.03762], [30000, 0.03819], [60000, 0.03876]],
}
YONKERS_RATE = 0.1675  # IT-201-I (2025) page 17, Yonkers worksheet line m


# ---- Where a ZCTA's residents live (shared with vt.py and va.py) ----

ACS = GEO / "acsdt5y2024-b01003.dat"


def _land(path, kind: str, fips: str) -> dict[str, int]:
    """{GEOID: total land m2} for one state's areas in a 2020 ZCTA relationship file."""
    out = {}
    with open(path, encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        i = {h: n for n, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            g = p[i[f"GEOID_{kind}_20"]]
            if g.startswith(fips):
                out[g] = int(p[i[f"AREALAND_{kind}_20"]] or 0)
    return out


@functools.lru_cache(maxsize=None)
def _density_tables(st: str, remap: tuple = ()):
    """Per-state tables for resident_estimate: county subdivision land, place land, place
    residents by county subdivision, and the density of each subdivision outside places.

    ACS summary level 070 (state-county-county subdivision-place) gives residents of each place
    part and of each subdivision's remainder (place code 99999). `remap` folds 2024 subdivision
    codes into their 2020 ones (VT's Essex Junction split from Essex in 2022)."""
    fips = FIPS_OF[st]
    remap = dict(remap)
    sub_land = _land(GEO / "tab20_zcta520_cousub20_natl.txt", "COUSUB", fips)
    place_land = _land(RAW / "tab20_zcta520_place20_natl.txt", "PLACE", fips)
    rest: dict[str, int] = defaultdict(int)
    in_place: dict[str, dict[str, int]] = defaultdict(lambda: defaultdict(int))
    with open(ACS) as f:
        for line in f:
            if not line.startswith("0700000US" + fips):
                continue
            g, e, _ = line.split("|")
            sub, place = g[9:19], g[19:]
            sub = remap.get(sub, sub)
            if place == "99999":
                rest[sub] += int(e)
            else:
                in_place[fips + place][sub] += int(e)
    place_pop = {p: sum(by.values()) for p, by in in_place.items()}
    # A place's land is split across subdivisions in proportion to its residents in each.
    placed = defaultdict(float)
    for p, by in in_place.items():
        for sub, n in by.items():
            if place_pop[p]:
                placed[sub] += place_land.get(p, 0) * n / place_pop[p]
    rest_density = {s: rest[s] / max(land - placed[s], 0.02 * land, 1) for s, land in sub_land.items()}
    return place_land, in_place, place_pop, rest_density


@functools.lru_cache(maxsize=None)
def _zcta_totals() -> dict[str, tuple[int, int]]:
    """{zcta: (land m2, ACS 2024 residents)}."""
    land = {}
    with open(GEO / "tab20_zcta520_cousub20_natl.txt", encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        i = {h: n for n, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            if p[i["GEOID_ZCTA5_20"]]:
                land[p[i["GEOID_ZCTA5_20"]]] = int(p[i["AREALAND_ZCTA5_20"]] or 0)
    pop = {}
    with open(ACS) as f:
        for line in f:
            if line.startswith("860Z200US"):
                g, e, _ = line.split("|")
                pop[g[9:]] = int(e)
    return {z: (land[z], pop.get(z, 0)) for z in land}


def resident_estimate(ctx, st: str, z: str, remap: tuple = ()):
    """Estimated residents of z in each county subdivision part, and in each place part.

    Returns ({cousub GEOID: people}, {(cousub GEOID, place GEOID): people}). Each place's
    residents are spread evenly over its land. The rest of z's ACS population is shared among
    the subdivisions' areas outside places in proportion to their density there times land."""
    place_land, in_place, place_pop, rest_density = _density_tables(st, remap)
    zland, zpop = _zcta_totals().get(z, (0, 0))
    fips = FIPS_OF[st]
    subs = {a.geoid: a.share for a in ctx.cousubs(z) if a.geoid.startswith(fips)}
    by_place: dict[tuple, float] = defaultdict(float)
    placed: dict[str, float] = defaultdict(float)
    for p in ctx.places(z):
        if p.geoid not in in_place or not place_land.get(p.geoid):
            continue
        density = place_pop[p.geoid] / place_land[p.geoid]
        # A place spanning several subdivisions is split by its residents in each, weighted by
        # how much of z each covers (so a sliver of a borough doesn't take half of NYC's part).
        cs = {s: n * subs[s] for s, n in in_place[p.geoid].items() if subs.get(s, 0) > 0} or dict(in_place[p.geoid])
        total = sum(cs.values()) or 1
        for s, w in cs.items():
            part = p.share * w / total
            placed[s] += part
            by_place[(s, p.geoid)] += part * density * zland
    rest = {s: max(0.0, share - placed[s]) * rest_density.get(s, 0) * zland for s, share in subs.items()}
    rest_total = sum(rest.values())
    if zpop and rest_total:
        scale = max(0.25, min(4.0, (zpop - sum(by_place.values())) / rest_total))
        rest = {s: v * scale for s, v in rest.items()}
    by_sub: dict[str, float] = defaultdict(float, rest)
    for (s, _), n in by_place.items():
        by_sub[s] += n
    return dict(by_sub), dict(by_place)


def most_residents(weights: dict, land_rule, margin: float = 1.15):
    """The key with the most estimated residents. The land rule's answer stands unless nobody is
    estimated to live in z, or another key beats it by `margin` (the estimate is rough, so a
    near tie isn't enough to override what covers most of the land)."""
    weights = {k: v for k, v in weights.items() if v > 0}
    if not weights:
        return land_rule
    best = max(weights, key=weights.get)
    return best if weights[best] > margin * weights.get(land_rule, 0) else land_rule


def pub718(ctx) -> tuple[dict[str, float], dict[str, float]]:
    """({county FIPS: combined %}, {place GEOID: combined %}) parsed from Pub 718."""
    counties = ctx.county_by_name(STATE)
    cities = {norm(n): g for g, n in ctx.place_names(STATE).items() if n.endswith(" city")}
    county_rates, city_rates = {}, {}
    for line in pdf_text(PUB718).splitlines():
        # Borough cross-references ('*Queens – see New York City') carry no rate.
        line = re.sub(r"\*?[A-Z][\w. ]*?(?: \([^)]*\))? – see New York City", "   ", line)
        for m in ENTRY.finditer(line):
            name, whole, frac, _code = m.groups()
            rate = float(int(whole) + FRACTIONS[frac])
            name = name.strip()
            if name == "New York State only":
                continue
            if name == "New York City":
                for f in NYC_COUNTIES:
                    county_rates[f] = rate
            elif name.endswith("(city)"):
                key = norm(name.replace("(city)", ""))
                if key not in cities:
                    raise ValueError(f"NY: Pub 718 city {name!r} matches no Census city")
                city_rates[cities[key]] = rate
            else:
                key = norm(re.sub(r"\(.*\)", "", name))
                if key not in counties:
                    raise ValueError(f"NY: Pub 718 county {name!r} matches no Census county")
                county_rates[counties[key]] = rate
    missing = set(ctx.county_names(STATE)) - set(county_rates)
    if missing:
        raise ValueError(f"NY: no Pub 718 rate for counties {sorted(missing)}")
    if len(city_rates) != 18:
        raise ValueError(f"NY: expected 18 cities in Pub 718, parsed {len(city_rates)}")
    return county_rates, city_rates


def zones(ctx) -> dict[str, tuple[float, tuple[str, ...]]]:
    """{zcta: (sales %, local income tax ids)} for the side of any county or city line where
    most of the ZCTA's residents live."""
    county_rates, city_rates = pub718(ctx)

    def zone(county: str, place: str | None):
        rate = city_rates.get(place, county_rates[county])
        if county in NYC_COUNTIES:
            return rate, ("NY-nyc",)
        if place == YONKERS:
            return rate, ("NY-yonkers",)
        return rate, ()

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        land_rule = zone(ctx.county(z).geoid, p.geoid if p else None)
        by_sub, by_place = resident_estimate(ctx, STATE, z)
        weights: dict = defaultdict(float)
        for sub, w in by_sub.items():
            in_city = 0.0
            for (s, place), pw in by_place.items():
                if s == sub and place in city_rates:
                    weights[zone(sub[:5], place)] += pw
                    in_city += pw
            weights[zone(sub[:5], None)] += w - in_city
        out[z] = most_residents(weights, land_rule)
    return out


def sales(ctx):
    return {z: (rate, 0.0) for z, (rate, _) in zones(ctx).items()}


def check_it201i() -> None:
    """The bracket table above must match the rate schedule and worksheet printed in IT-201-I."""
    text = re.sub(r"\s+", " ", pdf_text(IT201I))
    sched = text[text.index("New York City tax rate schedule"):]
    for status, rows in NYC_BRACKETS.items():
        for over, rate in rows:
            if f"{rate * 100:.3f}%" not in sched or f"{over:,}" not in sched:
                raise ValueError(f"NY: NYC bracket {status} {over} {rate} not found in IT-201-I")
    if str(YONKERS_RATE) not in text:
        raise ValueError("NY: Yonkers surcharge rate not found in IT-201-I")


def income(ctx):
    check_it201i()
    jurisdictions = {
        "NY-nyc": {
            "name": "New York City resident income tax",
            "state": STATE,
            "level": "city",
            "base": "stateTaxableIncome",
            "brackets": NYC_BRACKETS,
            "source": "ny-it201i-2025",
            "note": "2025 rate schedule, unchanged for 2026. NYC household, school tax and income tax elimination credits aren't modeled.",
        },
        "NY-yonkers": {
            "name": "Yonkers resident income tax surcharge",
            "state": STATE,
            "level": "city",
            "base": "stateTax",
            "rate": YONKERS_RATE,
            "source": "ny-it201i-2025",
            "note": "16.75% of net NY State tax. The refundable state credits that come off the base aren't modeled.",
        },
    }
    assign = {z: list(ids) for z, (_, ids) in zones(ctx).items() if ids}
    return jurisdictions, assign
