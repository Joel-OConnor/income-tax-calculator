"""Michigan: no local sales tax (simple.py). 24 cities levy an income tax under the City Income
Tax Act. Residents pay the resident rate on income less a per-exemption allowance (filer,
spouse, dependents). Rates and exemption amounts are the City of Grand Rapids' table of all
24 Michigan income tax cities, except Saginaw, where the city's own page gives 1.5% (the Grand
Rapids table says 1%) and a $750 filing threshold, used here as its exemption (the Grand
Rapids table says $1,000). Detroit's 2.4% and $600 exemption are also on detroitmi.gov.

A ZCTA gets the city tax most of its residents pay, estimated from ACS 2024 population
(`resident_by_rate` and `resident_estimate` in nd.py), not the city covering most of its land.
Michigan city ZIPs reach into townships (Jackson is under a third of 49201-49203's land but most
of their residents), and Hamtramck and Highland Park are enclaves inside Detroit ZIPs (48212,
48203), so the land rule left most taxing cities off the map and gave enclave residents
Detroit's 2.4%. Where nobody is estimated to live, the land rule decides. Cities are matched to
Census places by name; all 24 names are unique in Michigan.
"""

from ctx import norm
from states.nd import resident_by_rate

STATE = "MI"

SOURCES = {
    "mi-gr-cities": {
        "name": "City of Grand Rapids, other Michigan cities with income tax (rates and exemptions)",
        "url": "https://www.grandrapidsmi.gov/departments/fiscal-services/income-tax/other-michigan-cities-with-income-tax/",
    },
    "mi-saginaw": {
        "name": "City of Saginaw, income tax",
        "url": "https://www.saginaw-mi.com/416/Income-Tax",
    },
    "mi-detroit": {
        "name": "City of Detroit, income tax",
        "url": "https://detroitmi.gov/taxonomy/term/2286",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which city most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
}

NOTES = [
    "24 cities tax residents' income: Detroit 2.4%, Highland Park 2%, Grand Rapids and Saginaw 1.5%, the rest 1%.",
    "Non-residents who work in a taxing city pay half its resident rate (Detroit 1.2%). A resident who works in another taxing city gets a credit for that city's tax, up to what the home city charges non-residents (MCL 141.665).",
    "Each city lets you subtract a set amount per exemption, usually $600; city taxes also exempt Social Security and pensions, which this estimate doesn't separate out.",
    "A ZIP gets a city's tax when most of its residents live in that city (estimated from Census population), so small taxing cities that share a ZIP with a bigger area (Highland Park, Muskegon Heights, Benton Harbor, Big Rapids and others) don't show up on any ZIP.",
]

# City of Grand Rapids table (24 rows): resident rate, exemption per person.
CITIES = {
    "Albion": (0.01, 600),
    "Battle Creek": (0.01, 750),
    "Benton Harbor": (0.01, 750),
    "Big Rapids": (0.01, 600),
    "Detroit": (0.024, 600),
    "East Lansing": (0.01, 600),
    "Flint": (0.01, 600),
    "Grand Rapids": (0.015, 600),
    "Grayling": (0.01, 3000),
    "Hamtramck": (0.01, 600),
    "Highland Park": (0.02, 600),
    "Hudson": (0.01, 1000),
    "Ionia": (0.01, 700),
    "Jackson": (0.01, 600),
    "Lansing": (0.01, 600),
    "Lapeer": (0.01, 600),
    "Muskegon": (0.01, 600),
    "Muskegon Heights": (0.01, 600),
    "Pontiac": (0.01, 600),
    "Port Huron": (0.01, 600),
    "Portland": (0.01, 1000),
    "Saginaw": (0.015, 750),  # city's own page: 1.50% resident, $750 threshold
    "Springfield": (0.01, 750),
    "Walker": (0.01, 600),
}
SOURCE_OF = {"Saginaw": "mi-saginaw", "Detroit": "mi-detroit"}


def income(ctx):
    places = ctx.place_names(STATE)
    jurisdictions, by_place, missed = {}, {}, []
    for city, (rate, exemption) in CITIES.items():
        hits = [g for g, n in places.items() if norm(n) == norm(city)]
        if len(hits) != 1:
            missed.append((city, hits))
            continue
        jid = f"MI-{norm(city)}"
        jurisdictions[jid] = {
            "name": f"{city} city income tax",
            "state": STATE,
            "level": "city",
            "base": "stateAgi",
            "rate": rate,
            "exemption": exemption,
            "source": SOURCE_OF.get(city, "mi-gr-cities"),
            "situs": "both",
            # Non-residents pay half the resident rate (City of Grand Rapids table, all 24 cities).
            "nonresidentRate": round(rate / 2, 6),
            # MCL 141.665: credit for tax paid to the work city, at most the home city's non-resident tax.
            "creditGroup": "MI-city",
            "creditLimit": "homeNonresidentRate",
        }
        by_place[hits[0]] = jid
    if missed:
        raise ValueError(f"MI: cities not matched to one Census place: {missed}")
    def rate_of(_county: str, place: str | None):
        return by_place.get(place)

    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        jid = resident_by_rate(ctx, STATE, z, rate_of, rate_of("", p.geoid if p else None))
        if jid:
            assign[z] = [jid]
    used = {i for ids in assign.values() for i in ids}
    print(f"  MI: cities covering no ZCTA: {sorted(set(jurisdictions) - used)}")
    return {k: v for k, v in jurisdictions.items() if k in used}, assign
