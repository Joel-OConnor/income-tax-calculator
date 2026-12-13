"""Alabama: state, county and city sales taxes from ALDOR's tax rates file, and municipal
occupational license taxes (plus Macon County's) as local wage taxes.

Sales tax. The file has one row per levy (Locality Code) and rate type with active and inactive
dates (both inclusive). Rows used: TaxType ST (sales), Rate Type GENER (general) and GROC (food),
active on 2026-10-01. Counties are 7xxx codes, cities 9xxx. "UNABATED" codes are the share of a
levy that can't be abated for industry, not extra taxes, so they're skipped.

Each city row repeats once per county code that applies in the city and its police jurisdiction
(PJ). County levies are often split by area: "CL" codes apply inside city limits, "PJ" codes in
police jurisdictions, "UNINC"/"EXC" codes outside the cities, and some codes are add-ons
(Elmore County's 2025 "ENHAN" levy is in addition to its base levy 7026, per ALDOR's notice).
So for a city ZCTA, the county part is the city's listed county codes for that county, minus PJ-only
codes. Outside-city codes ("UNINC", "EXC ...") are dropped only when the city also lists a code
that applies inside its limits; towns that list only an outside-city code pay it (Brundidge, Banks
and Goshen pay Pike's "EXC CL TROY" 3.5%, Grant and Union Grove pay Marshall's "EXC 4 CITIES" 2%).
When a city-limits ("CL") code is listed, the county's plain base code is the PJ's rate there and
is dropped. For a ZCTA outside a city it's the county's
base code (7000 + ALDOR county number), with overrides where the base isn't the outside-city levy.

Grocery rate: 2% state plus each levy's GROC row, or its GENER rate where it has no GROC row.

Police jurisdiction taxes (half the city rate, in a band up to 3 miles outside city limits) are
left out: ALDOR has no maps of them, and their county codes cover only the PJ itself.
"""

from __future__ import annotations

import re
from collections import defaultdict

from ctx import TAX, csv_rows, norm

STATE = "AL"

SOURCES = {
    "al-dor-taxrates": {
        "name": "Alabama DOR, local city and county tax rates file (current and historical)",
        "url": "https://www.revenue.alabama.gov/wp-content/uploads/2024/03/taxrates.csv",
    },
    "al-dor-state": {
        "name": "Alabama DOR, state sales and use tax rates (4% general, 2% food from 2025-09-01)",
        "url": "https://www.revenue.alabama.gov/sales-use/state-sales-use-tax-rates/",
    },
    "al-alm-occupational": {
        "name": "Alabama League of Municipalities, municipal tax rates: occupational taxes (an association survey, not a state list)",
        "url": "https://alalm.sophicity.com/TaxRates.aspx",
    },
    "al-opelika-2025": {
        "name": "Opelika Observer, council cuts occupational license fee from 1.5% to 1% effective April 1, 2025",
        "url": "https://opelikaobserver.com/?p=106007",
    },
    "al-macon-act": {
        "name": "Act 2019 (SB418), Macon County occupational tax, amending Ala. Code 45-44-244.31",
        "url": "https://alison.legislature.state.al.us/files/pdf/SearchableInstruments/2019RS/PrintFiles/SB418-Enr.pdf",
    },
}

NOTES = [
    "Rates are the 4% state rate plus county and city taxes inside city limits, or the county's outside-city rate elsewhere. Police jurisdiction taxes that many cities charge just outside their limits are left out.",
    "Groceries pay 2% to the state plus local taxes, which most cities and counties still charge in full on food.",
    "About 25 cities, including Birmingham, Bessemer, Auburn, Opelika and Gadsden, tax wages earned there (0.5% to 2%), from a League of Municipalities survey that may be out of date. Only cities covering most of a ZIP are applied, so Gadsden and many small towns are missed.",
    "Macon County's 1% wage tax is applied outside Tuskegee and Shorter; the law lets the county levy it, but whether it does wasn't confirmed.",
]

ON = "20261001"
STATE_GENERAL, STATE_GROCERY = 4.0, 2.0
FILE = TAX / "AL_taxrates.csv"

# Counties whose outside-city levy isn't the base code 7000 + county number (codes from the file).
UNINC = {
    9: ["7109"],  # Chambers: 7009 is city limits only, 7109 the unincorporated areas
    26: ["7026", "7470"],  # Elmore: base plus the 2025 enhancement in unincorporated areas
    27: ["7727"],  # Escambia: 7027 is the city-limits rate, 7727 everywhere outside the five cities
    45: ["7045", "7745"],  # Madison: outside-Huntsville levy plus the countywide levy
}

# ALDOR city names that don't match a Census place name.
CITY_ALIASES = {
    "OWENS CROSS RD": "Owens Cross Roads", "WESTOVER SALES & USE": "Westover", "FAIRFIELD S&U": "Fairfield",
    "SAMSON SALES": "Samson",
}
# Levies on special districts inside a city (Spanish Fort's East Shore and Town Center districts)
# and towns incorporated after 2020 (Census still has them as CDPs or nothing); none of them
# covers most of a ZCTA, so they are reported and skipped.
SKIP_CITIES = {"9105", "9190", "9191", "9192", "9202", "9203"}
# Pollard (0% city tax) lists both 7027 and 7727, but it isn't one of the four cities on 7127 or the
# one on 7227, so it is outside "ESCAMBIA COUNTY EXC 5 CITIES" and pays 7727 (5%), not 7027.
CITY_COUNTY = {"9776": {27: ["7727"]}}


def _active(r: dict) -> bool:
    return r["Active Date"] <= ON and (not r["Inactive Date"] or ON <= r["Inactive Date"])


def levies():
    """Active ST levies: {code: {name, county (ALDOR number), general, grocery, counties (set)}}."""
    rows = csv_rows(FILE)
    head = rows[0]
    out: dict[str, dict] = {}
    for p in rows[1:]:
        r = dict(zip(head, p))
        if r["TaxType"] != "ST" or r["Rate Type"] not in ("GENER", "GROC") or not _active(r):
            continue
        name = r["Locality Name"].strip()
        if "UNABA" in name:
            continue
        code = r["Locality Code"]
        lv = out.setdefault(code, {"name": name, "county": int(r["County Number"]), "counties": set()})
        key = "general" if r["Rate Type"] == "GENER" else "grocery"
        rate = float(r["Rate"])
        if lv.get(key, rate) != rate:
            raise ValueError(f"AL: {code} {name} has two {key} rates")
        lv[key] = rate
        if r["County Code"]:
            lv["counties"].add(r["County Code"])
    for code, lv in out.items():
        lv.setdefault("general", 0.0)
        lv.setdefault("grocery", lv["general"])  # no food row: the levy's general rate applies
    return out


def _county_name(n: str) -> str:
    return re.split(r" CO\b| COUNTY\b", n)[0]


def _outside_only(n: str) -> bool:
    """Codes for the area outside some cities. Madison's "EXC CL HUNTSVILLE" applies in its other cities."""
    return bool(re.search(r"UNINC", n) or (re.search(r"\bEXC\b", n) and "HUNTSVILLE" not in n))


def _city_part(lv_county: dict[str, dict], listed: set[str]) -> list[str]:
    """The county codes that apply inside a city's limits, from those the city lists for one county."""
    keep = []
    for c in listed:
        n = lv_county[c]["name"]
        if re.search(r"\bPJ\b", n) and not re.search(r"\bCL\b", n) and not _outside_only(n):
            continue  # police jurisdiction only
        keep.append(c)
    # An outside-city code is the PJ's rate when the city also lists an inside-limits code for this
    # county (Troy: 7055 EXC CL TROY and 7755 CL TROY); when it's all the city lists, the town is one
    # of the areas it covers (Brundidge: 7055 only; Southside's Calhoun part: 7008 UNINC AREA & PJ).
    if any(not _outside_only(lv_county[c]["name"]) for c in keep):
        keep = [c for c in keep if not _outside_only(lv_county[c]["name"])]
    if any(re.search(r"\bCL\b", lv_county[c]["name"]) and "ENHAN" not in lv_county[c]["name"] for c in keep):
        keep = [c for c in keep if not re.fullmatch(r"[A-Z .]+ COUNTY", lv_county[c]["name"])]
    return keep


def _places_by_name(ctx) -> dict[str, list[str]]:
    """{norm(name): [place GEOIDs]}; a list, since two towns can share a normalized name."""
    out: dict[str, list[str]] = defaultdict(list)
    for g, n in sorted(ctx.place_names(STATE).items()):
        out[norm(n)].append(g)
    return out


def sales(ctx):
    lv = levies()
    county_lv = {c: v for c, v in lv.items() if c.startswith("7")}
    by_name = ctx.county_by_name(STATE)
    fips_of: dict[int, str] = {}
    for n in range(1, 68):
        base = county_lv[str(7000 + n)]
        fips_of[n] = by_name[norm(_county_name(base["name"]))]
    if len(set(fips_of.values())) != 67:
        raise ValueError("AL: county crosswalk isn't one to one")
    aldor_of = {f: n for n, f in fips_of.items()}

    def total(codes):
        return sum(county_lv[c]["general"] for c in codes), sum(county_lv[c]["grocery"] for c in codes)

    # Cities: GEOID -> list of (city levy, {ALDOR county number: [county codes inside limits]})
    places = _places_by_name(ctx)
    place_counties: dict[str, set[str]] = defaultdict(set)
    for z in ctx.zctas(STATE):
        for a in ctx.places(z):
            if a.share > 0:
                place_counties[a.geoid] |= {c.geoid for c in ctx.counties(z) if c.share > 0}
    cities: dict[str, list] = defaultdict(list)
    unmatched = []
    for code, v in lv.items():
        if not code.startswith("9") or code in SKIP_CITIES:
            continue
        name = CITY_ALIASES.get(v["name"], re.sub(r" WITHIN .*", "", v["name"]))
        cands = places.get(norm(name), [])
        if len(cands) > 1:
            # Same name after norm() ("LAKE VIEW" in Jefferson/Tuscaloosa, "LAKEVIEW" in DeKalb):
            # keep the place in the levy's own county.
            want = {fips_of[county_lv[c]["county"]] for c in v["counties"] if c in county_lv}
            cands = [g for g in cands if want & place_counties[g]]
        g = cands[0] if len(cands) == 1 else None
        if not g:
            unmatched.append(f"{code} {v['name']} ({v['general']}%)")
            continue
        by_county = defaultdict(set)
        for c in v["counties"]:
            if c in county_lv:  # codes with no active ST levy (e.g. restaurant-only) drop out
                by_county[county_lv[c]["county"]].add(c)
        parts = {n: _city_part(county_lv, cs) for n, cs in by_county.items()}
        parts.update(CITY_COUNTY.get(code, {}))
        cities[g].append((v, parts))
    if unmatched:
        print(f"AL: {len(unmatched)} city levies not matched to a Census place: {unmatched}")

    out = {}
    for z in ctx.zctas(STATE):
        n = aldor_of[ctx.county(z).geoid]
        p = ctx.place(z)
        if p and p.geoid in cities:
            # A city split across counties has one levy per county ("PHENIX CITY WITHIN LEE CO"):
            # use the levies that list this ZCTA's county, else the first one and the county's base.
            here = [(v, parts) for v, parts in cities[p.geoid] if n in parts] or cities[p.geoid][:1]
            g = sum(v["general"] for v, _ in here)
            f = sum(v["grocery"] for v, _ in here)
            county_codes = {c for _, parts in here for c in parts.get(n, [])}
            if not any(n in parts for _, parts in here):
                county_codes = set(UNINC.get(n, [str(7000 + n)]))
            cg, cf = total(county_codes)
            out[z] = (STATE_GENERAL + g + cg, STATE_GROCERY + f + cf)
        else:
            cg, cf = total(UNINC.get(n, [str(7000 + n)]))
            out[z] = (STATE_GENERAL + cg, STATE_GROCERY + cf)
    return out


# ---- Local income taxes: occupational license taxes on wages earned in the city ----

# Alabama League of Municipalities survey (al-alm-occupational), Opelika per al-opelika-2025.
OCCUPATIONAL = {
    "Attalla": 0.02, "Auburn": 0.01, "Bear Creek": 0.01, "Bessemer": 0.01, "Birmingham": 0.01,
    "Brilliant": 0.01, "Fairfield": 0.01, "Gadsden": 0.02, "Glencoe": 0.02, "Goodwater": 0.0075,
    "Guin": 0.01, "Hackleburg": 0.01, "Haleyville": 0.01, "Hamilton": 0.01, "Leeds": 0.01,
    "Lynn": 0.01, "Midfield": 0.01, "Mosses": 0.01, "Opelika": 0.01, "Rainbow City": 0.02,
    "Red Bay": 0.005, "Shorter": 0.01, "Southside": 0.02, "Sulligent": 0.01, "Tuskegee": 0.02,
}
MACON = "01087"


def income(ctx):
    places = {}
    for k, gs in _places_by_name(ctx).items():
        if k in {norm(c) for c in OCCUPATIONAL} and len(gs) > 1:
            raise ValueError(f"AL: occupational tax city {k} matches {len(gs)} places")
        places[k] = gs[0]
    jurisdictions, by_place = {}, {}
    for city, rate in OCCUPATIONAL.items():
        g = places.get(norm(city))
        if not g:
            raise ValueError(f"AL: occupational tax city {city} not matched")
        jid = f"AL-{re.sub(r'[^a-z]', '', city.lower())}"
        jurisdictions[jid] = {
            "name": f"{city} occupational tax",
            "state": STATE,
            "level": "city",
            "base": "wages",
            "rate": rate,
            "source": "al-opelika-2025" if city == "Opelika" else "al-alm-occupational",
            "note": "Owed on wages earned in the city, whatever your home.",
            "situs": "work",
        }
        by_place[g] = jid
    jurisdictions["AL-macon"] = {
        "name": "Macon County occupational tax",
        "state": STATE,
        "level": "county",
        "base": "wages",
        "rate": 0.01,
        "source": "al-macon-act",
        "note": "Applies in Macon County outside Tuskegee and Shorter, which have their own.",
        "situs": "work",
    }
    exempt = {by_place[places[norm("Tuskegee")]], by_place[places[norm("Shorter")]]}
    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        ids = [by_place[p.geoid]] if p and p.geoid in by_place else []
        if ctx.county(z).geoid == MACON and not (set(ids) & exempt):
            ids.append("AL-macon")
        if ids:
            assign[z] = ids
    # Cities that don't cover most of any ZCTA (Gadsden, Attalla and other small towns) can't be
    # assigned under the land-majority rule; keep only the taxes that reach some ZCTA.
    used = {i for ids in assign.values() for i in ids}
    unused = sorted(set(jurisdictions) - used)
    if unused:
        print(f"AL: occupational taxes in no majority-city ZCTA, left out: {unused}")
    return {k: v for k, v in jurisdictions.items() if k in used}, assign
