"""Oregon: no sales tax (simple.py). Three local income taxes in the Portland area, all on Oregon
taxable income, per the City of Portland Revenue Division (which administers all three):

  - Metro Supportive Housing Services tax: 1% of income over $128,000 single, $205,000 joint
    and head of household (2026). Metro's boundary isn't in raw/geo, so Metro is taken as the
    24 Metro cities plus the urban unincorporated communities (CDPs) of Washington and
    Clackamas counties, plus METRO_ZCTAS (below) where most residents live outside any place.
  - Multnomah County Preschool for All tax: 1.5% over $125,000 single / $200,000 joint, and
    another 1.5% over $250,000 / $400,000; head of household uses the joint thresholds.
    Multnomah County residents.
  - Portland Arts Tax: $50 per filer ($100 joint) when Oregon taxable income is over $20,000
    single / $40,000 joint and head of household. Portland city residents.

Matching ZCTAs: a ZCTA takes the set of these taxes most of its residents pay, estimated from
ACS 2024 population (`resident_by_rate` and `resident_estimate` in nd.py), not the places
covering most of its land. Metro's edge ZIPs (Hillsboro 97123/97124, Gresham 97080, Oregon City
97045, West Linn, Wilsonville, Forest Grove, Sherwood) are mostly farmland and forest by area
but mostly city residents. Where nobody is estimated to live, the land rule decides.

The statewide 0.1% transit tax is statewide, not local, and TriMet / Lane Transit payroll taxes
are paid by employers, so neither is here.
"""

from ctx import norm
from states.nd import resident_by_rate

STATE = "OR"

SOURCES = {
    "or-portland-personal-tax": {
        "name": "City of Portland Revenue Division, personal income taxes (Metro SHS and Multnomah County PFA)",
        "url": "https://www.portland.gov/revenue/personal-tax",
    },
    "or-portland-arts-tax": {
        "name": "City of Portland Revenue Division, Arts Tax",
        "url": "https://www.portland.gov/revenue/arts-tax",
    },
    "metro-boundary-gis": {
        "name": "Oregon Metro, RLIS open data map service, Metro Boundary layer (checked by point queries, not downloaded)",
        "url": "https://gis.oregonmetro.gov/arcgis/rest/services/OpenData/BoundaryDataWebMerc/MapServer/3",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which city and county most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
}

NOTES = [
    "Metro (most of the Portland urban area) taxes 1% of taxable income over $128,000 single or $205,000 joint; ZIPs are counted as in Metro when most residents live in its cities and urban unincorporated communities (estimated from Census population), so a few edge ZIPs can be off.",
    "Multnomah County adds 1.5% over $125,000 single / $200,000 joint and 3% over $250,000 / $400,000.",
    "Portland residents also owe the $50 Arts Tax ($100 joint) when taxable income is over $20,000 single or $40,000 joint.",
]

MULTNOMAH = "41051"
PORTLAND = "Portland city"

# Incorporated cities inside Metro's jurisdictional boundary.
METRO_CITIES = [
    "Portland", "Gresham", "Beaverton", "Hillsboro", "Tigard", "Lake Oswego", "Tualatin", "West Linn",
    "Oregon City", "Milwaukie", "Happy Valley", "Wilsonville", "Sherwood", "Forest Grove", "Cornelius",
    "Troutdale", "Fairview", "Wood Village", "Gladstone", "Durham", "King City", "Johnson City",
    "Maywood Park", "Rivergrove",
]
# Census-designated places in the urban unincorporated parts of Washington and Clackamas
# counties, inside the Metro boundary.
METRO_CDPS = [
    "Aloha", "Bethany", "Cedar Mill", "Cedar Hills", "Oak Hills", "Rockcreek", "West Slope",
    "Raleigh Hills", "Garden Home-Whitford", "Metzger", "Bull Mountain", "Marlene Village",
    "West Haven-Sylvan", "Oak Grove", "Oatfield", "Jennings Lodge",
    # The former city of Damascus (disincorporated in 2016), inside Metro since the 2002 UGB
    # expansion. 52 of 62 grid points over 97089 fall in Metro's boundary layer.
    "Damascus",
]
# ZCTAs whose residents mostly live outside any Census place but inside Metro, so the place
# lists above miss them. Checked against Metro's boundary layer (metro-boundary-gis) with point
# queries on a 0.006 degree grid over each ZCTA.
#   97015 Clackamas (Clackamas Town Center, Sunnyside): about 18,600 of its 24,400 residents are
#         in unincorporated Northwest Clackamas CCD; all 77 grid points are inside Metro.
# Not added: 97009 Boring, where 21 of 88 grid points are inside Metro and most residents live
# in the rural part outside it.
METRO_ZCTAS = {"97015"}


def metro_places(ctx) -> set[str]:
    cities = ctx.place_names(STATE)
    cdps = {g: n for g, n in ctx.place_names(STATE, incorporated_only=False).items() if g not in cities}
    out, missed = set(), []
    for names, table in ((METRO_CITIES, cities), (METRO_CDPS, cdps)):
        for name in names:
            hits = [g for g, n in table.items() if norm(n) == norm(name)]
            if len(hits) != 1:
                missed.append((name, hits))
            out.update(hits)
    if missed:
        raise ValueError(f"OR: Metro places not matched to one Census place: {missed}")
    return out


def income(ctx):
    jurisdictions = {
        "OR-metro-shs": {
            "name": "Metro Supportive Housing Services tax",
            "state": STATE,
            "level": "metro",
            "base": "stateTaxableIncome",
            "rate": 0.01,
            "threshold": {"single": 128000, "mfj": 205000, "hoh": 205000},
            "source": "or-portland-personal-tax",
            "situs": "both",
            "note": "Metro area approximated from city and community boundaries, checked against Metro's boundary map",
        },
        "OR-multnomah-pfa": {
            "name": "Multnomah County Preschool for All tax",
            "state": STATE,
            "level": "county",
            "base": "stateTaxableIncome",
            "brackets": {
                "single": [[0, 0], [125000, 0.015], [250000, 0.03]],
                "mfj": [[0, 0], [200000, 0.015], [400000, 0.03]],
                "hoh": [[0, 0], [200000, 0.015], [400000, 0.03]],
            },
            "source": "or-portland-personal-tax",
            "situs": "both",
        },
        "OR-portland-arts": {
            "name": "Portland Arts Tax",
            "state": STATE,
            "level": "city",
            "base": "stateTaxableIncome",
            "flat": {"single": 50, "mfj": 100, "hoh": 50},
            "minBase": {"single": 20000, "mfj": 40000, "hoh": 40000},
            "source": "or-portland-arts-tax",
            "note": "Owed when Oregon taxable income is over the threshold",
        },
    }
    metro = metro_places(ctx)
    portland = [g for g, n in ctx.place_names(STATE).items() if n == PORTLAND]
    if len(portland) != 1:
        raise ValueError(f"OR: Portland city {portland}")

    def rate_of(county: str, place: str | None) -> tuple:
        ids = []
        if place in metro:
            ids.append("OR-metro-shs")
        if county == MULTNOMAH:
            ids.append("OR-multnomah-pfa")
        if place == portland[0]:
            ids.append("OR-portland-arts")
        return tuple(ids)

    assign = {}
    for z in ctx.zctas(STATE):
        # Land rule, used only where nobody is estimated to live: Metro when its places together
        # cover half the land, Multnomah by main county, Portland when it covers half the land.
        p = ctx.place(z)
        land = list(rate_of(ctx.county(z).geoid, p.geoid if p else None))
        if sum(a.weight for a in ctx.places(z) if a.geoid in metro) >= 0.5 and "OR-metro-shs" not in land:
            land.insert(0, "OR-metro-shs")
        ids = resident_by_rate(ctx, STATE, z, rate_of, tuple(land), extra_places=metro)
        if z in METRO_ZCTAS and "OR-metro-shs" not in ids:
            ids = ("OR-metro-shs", *ids)
        if ids:
            assign[z] = list(ids)
    return jurisdictions, assign
