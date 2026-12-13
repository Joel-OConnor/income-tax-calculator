"""Colorado: sales tax by DR 0800 location (CDOR July-December 2026 rates), plus Denver's
occupational privilege tax (OPT).

CDOR's file has one row per location: each city or town in each county, each county's
unincorporated area, and some unincorporated communities and special-district areas. Every row
lists its tax layers (state, county, city, RTD, SCFD, RTA, fire, health, etc.) and total.
A ZCTA gets:
  - the row for its majority incorporated place in the ZCTA's main county (the plain row for that
    name; variants such as "(CD ONLY)", "(IN LID)" or PIF areas are not used), or that city's row
    in another county when the city has none in the main county;
  - otherwise the row of its majority Census CDP when CDOR lists that community by name in the
    county (e.g. Highlands Ranch, Louviers, Niwot), or names a fire district after it
    ("UNINCORPORATED (CIMARRON HILLS FPD)", "UNINCORPORATED (CLIFTON FPD)");
  - otherwise the county's main unincorporated row (location code CC0206). In Adams, Arapahoe
    and Douglas, that row includes RTD's 1%, and CDOR has a second "CD ONLY" unincorporated row
    for land outside RTD. With no RTD boundary file, a ZCTA is placed by its neighbours: the
    largest place in it with CDOR rows in that county that are all inside or all outside RTD
    decides; a ZCTA with no such place follows the nearest ZCTA (by interior point) in those three
    counties that was decided that way or by its own city row.
So special districts that cover only part of an unincorporated area (fire protection districts,
health districts, metropolitan districts) are applied only where CDOR folds them into a
city or community row.

Groceries: the state 2.9% does not apply. Per the file's exemption sheet, RTD, CD, FD, RTA,
MDT, MHA and HSD follow the state exemptions, so they don't apply either. A county or
state-collected city taxes food unless its exemption column has code A. Other districts (MTS,
LID, PSI, FPD, AD, ECD) tax food unless the special-district column has A. Self-collected
home-rule cities: the "Alternate City Rates" sheet gives the food-for-home rate where it differs
(Denver 0, Fort Collins 2.25, Northglenn 3, Timnath 2.25, Vail 4); any other home-rule city is
assumed to tax food at its full rate unless its city exemption column has A.
"""

import re

from ctx import TAX, norm, xlsx_rows

STATE = "CO"

SOURCES = {
    "co-cdor-2026h2": {
        "name": "Colorado DOR, jurisdiction codes and sales tax rates, July-December 2026",
        "url": "https://tax.colorado.gov/sites/default/files/2026-10/Colorado_Jurisdiction_Codes_Rates_July-Dec2026.xlsx",
    },
    "co-denver-opt": {
        "name": "City and County of Denver, business tax FAQs (occupational privilege tax)",
        "url": "https://denvergov.org/Government/Agencies-Departments-Offices/Agencies-Departments-Offices-Directory/Department-of-Finance/Our-Divisions/Treasury/Business-Tax-Information/Business-Tax-FAQ",
    },
    "co-gv-opt": {
        "name": "City of Greenwood Village, occupational privilege tax",
        "url": "https://www.greenwoodvillage.com/1220/Occupational-Privilege-Tax-OPT",
    },
    "co-glendale-opt": {
        "name": "City of Glendale, occupational privilege tax",
        "url": "https://glendale.co.us/355/Occupational-Privilege-Tax",
    },
    "co-aurora-opt": {
        "name": "City of Aurora, occupational privilege tax (repealed effective 2025-01-01)",
        "url": "https://auroragov.org/business_services/taxes/occupational_privilege_tax",
    },
}

NOTES = [
    "Rates stack the 2.9% state tax with county, city and district taxes (RTD, cultural, transit authorities). Small fire, health and metropolitan districts in unincorporated areas are left out, and RTD's edge in rural Adams, Arapahoe and Douglas counties is estimated from nearby towns.",
    "Groceries are exempt from state tax, but many counties and cities tax them. Self-collecting home-rule cities are assumed to tax groceries unless CDOR lists a lower food rate.",
    "Denver charges people who work there an occupational privilege tax of $5.75 a month ($69 a year). Greenwood Village and Glendale have smaller ones but don't cover most of any ZIP, so they aren't applied. Aurora repealed its OPT in 2025, and Sheridan's isn't included because no official city page states it.",
]

FILE = TAX / "CO_jurisdiction_rates_2026H2.xlsx"

# Layers that follow the state food exemption (Exemption Codes sheet).
FOOD_EXEMPT_DISTRICTS = {"State", "RTD", "CD", "FD", "RTA", "MDT", "MHA", "HSD"}

# CDOR location names that differ from Census 2020 names (after removing parentheticals).
ALIAS = {
    "CHERRY HILLS VLG": "Cherry Hills Village",
    "GREEN MTN FALLS": "Green Mountain Falls",
    "WILLAMSBURG": "Williamsburg",
    "ARVADA JEFFERSON": "Arvada",
    "RAYMER": "Raymer (New Raymer)",
}
# Sub-area rows of a city (improvement districts, PIF areas, RTD-only parts): never the city's main row.
VARIANTS = {"BROOMFIELD ARISTA LID", "BROOMFIELD FLATIRON LID", "JOHNSTOWN IN PIF", "LITTLETON-DOUGLAS", "MONUMENT PIF", "WELD/LOCHBUIE RTD ONLY"}
# Towns with no CDOR row (no town sales tax): they get the county's unincorporated row.
NO_ROW = {"Campo town", "Carbonate town"}


def _codes(s):
    return {c.strip() for c in re.split(r"[,.]", s or "") if c.strip()}


def _base(name, county):
    """'ALMA(IN HEALTH SERVICES DISTRICT)' -> 'ALMA'."""
    b = re.sub(r"\(.*$", "", name).strip()
    return ALIAS.get(b, b)


def _rows():
    rows = xlsx_rows(FILE, "By Name")
    hdr = rows[0]
    first = hdr.index("Tax Type")
    alt = {}
    for r in xlsx_rows(FILE, "Alternate City Rates")[1:]:
        if r and r[2] == "City (food home consumption)":
            alt[norm(r[0])] = float(r[3])
    out = []
    for r in rows[1:]:
        if not r or not r[0] or not r[1]:
            continue
        county = re.sub(r"\(.*$", "", r[2]).strip()
        layers = []
        for i in range(first, len(r) - 1, 3):
            if r[i]:
                t = "County" if r[i] == "Cnty" else r[i]
                layers.append((t, float(r[i + 1])))
        total = sum(v for _, v in layers)
        # Superior (Boulder part) lists 9.115 total over layers summing to 9.11; the total is used.
        if abs(total - float(r[7])) > 0.0051:
            raise ValueError(f"CO: {r[0]} layers {total} != total {r[7]}")
        total = float(r[7])
        self_coll = bool(r[3]) and "self" in r[3].lower()
        city_ex, county_ex, sd_ex = _codes(r[4]), _codes(r[5]), _codes(r[6])
        base = _base(r[0], county)
        food = 0.0
        for t, v in layers:
            if t in FOOD_EXEMPT_DISTRICTS:
                continue
            if t == "County":
                food += 0 if "A" in county_ex else v
            elif t == "City":
                if self_coll and norm(base) in alt:
                    food += alt[norm(base)]
                else:
                    food += 0 if "A" in city_ex else v
            else:
                food += 0 if "A" in sd_ex else v
        out.append(
            {
                "name": r[0].strip(),
                "base": base,
                "code": r[1],
                "county": county,
                "city": any(t == "City" for t, _ in layers),
                "rtd": any(t == "RTD" for t, _ in layers),
                "general": round(total, 4),
                "grocery": round(food, 4),
            }
        )
    return out


def _pick(rows):
    """The location row that stands for the whole city or community."""
    def rank(r):
        n = r["name"].upper()
        plain = "(" not in n and "PIF" not in n and "/" not in n
        return (not plain, "PIF" in n or "LID" in n or "CD ONLY" in n, "RTD" not in n, r["code"])
    return sorted(rows, key=rank)[0]


def sales(ctx):
    rows = _rows()
    by_county = ctx.county_by_name(STATE)
    code_county = {}
    for r in rows:
        f = by_county.get(norm(r["county"]))
        if not f:
            raise ValueError(f"CO: county {r['county']!r} not matched")
        cc = r["code"][:2]
        if code_county.setdefault(cc, f) != f:
            raise ValueError(f"CO: county code {cc} is both {code_county[cc]} and {f}")
        r["fips"] = f

    uninc = {}
    cd_only = {}  # county fips -> the unincorporated row for land outside RTD
    fpd_named = {}  # (fips, norm(community)) -> "UNINCORPORATED (<community> FPD)" row
    for r in rows:
        n = r["name"].upper()
        if n.startswith("UNINCORPORATED") and "CD ONLY" in n:
            if r["fips"] in cd_only or r["rtd"]:
                raise ValueError(f"CO: unexpected CD ONLY row {r['name']}")
            cd_only[r["fips"]] = r
        m = re.fullmatch(r"UNINCORPORATED \((.+) FPD\)", n.strip())
        if m:
            fpd_named[(r["fips"], norm(m.group(1)))] = r
    for f, r in cd_only.items():
        if r["code"][2:] != "0208":
            raise ValueError(f"CO: CD ONLY row {r['name']} has code {r['code']}")
    for r in rows:
        if r["code"][2:] == "0206":  # each county's main unincorporated location code
            if r["fips"] in uninc:
                raise ValueError(f"CO: two 0206 rows in {r['fips']}")
            uninc[r["fips"]] = r
    lacking = set(ctx.county_names(STATE)) - set(uninc) - {"08031", "08014"}  # Denver, Broomfield
    if lacking:
        raise ValueError(f"CO: counties with no unincorporated row {sorted(lacking)}")
    named = {}  # (fips, norm(base)) -> [rows]
    by_name = {}  # norm(base) -> [rows]
    for r in rows:
        if r["name"].upper().startswith("UNINCORPORATED") or r["base"] in VARIANTS:
            continue
        named.setdefault((r["fips"], norm(r["base"])), []).append(r)
        by_name.setdefault(norm(r["base"]), []).append(r)

    # every incorporated place should have a row; city-counties have no unincorporated row
    places = ctx.place_names(STATE)
    no_row = sorted(n for g, n in places.items() if norm(n) not in by_name and n not in NO_ROW)
    if no_row:
        raise ValueError(f"CO: incorporated places with no CDOR row: {no_row}")
    stray = sorted(
        {r["base"] for r in rows if r["city"] and r["base"] not in VARIANTS and norm(r["base"]) not in {norm(n) for n in places.values()}}
    )
    if stray:
        raise ValueError(f"CO: CDOR city rows matching no Census place: {stray}")

    # RTD status of each place's rows in a county: True all in, False all out, None mixed.
    rtd_of = {}
    for (f, k), rs in named.items():
        flags = {r["rtd"] for r in rs}
        rtd_of[(f, k)] = flags.pop() if len(flags) == 1 else None

    chosen = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        row = None
        p = ctx.place(z)
        if p:
            k = norm(p.name)
            if k in by_name:
                row = _pick(named.get((c, k)) or by_name[k])
        else:
            q = ctx.place(z, incorporated_only=False)
            if q and (c, norm(q.name)) in named:
                row = _pick(named[(c, norm(q.name))])
            elif q and (c, norm(q.name)) in fpd_named:
                row = fpd_named[(c, norm(q.name))]
        chosen[z] = row

    # RTD inside or outside, for ZCTAs on the county row in counties with a CD ONLY row.
    rtd = {}
    for z, row in chosen.items():
        c = ctx.county(z).geoid
        if c not in cd_only:
            continue
        if row is not None:
            k = (c, norm(row["base"]))
            if rtd_of.get(k) is not None:
                rtd[z] = rtd_of[k]
            continue
        for a in ctx.places(z):  # largest share first
            v = rtd_of.get((c, norm(a.name)))
            if v is not None:
                rtd[z] = v
                break
    decided = dict(rtd)
    for z, row in chosen.items():
        c = ctx.county(z).geoid
        if row is None and c in cd_only and z not in decided:
            x, y = ctx.point(z)
            near = min(
                decided,
                key=lambda w: ((ctx.point(w)[0] - x) * 0.77) ** 2 + (ctx.point(w)[1] - y) ** 2,
            )
            rtd[z] = decided[near]

    out = {}
    for z, row in chosen.items():
        c = ctx.county(z).geoid
        if row is None:
            row = uninc.get(c) if rtd.get(z, True) else cd_only[c]
        if row is None:
            raise ValueError(f"CO: {z} in {c} has no row")
        out[z] = (row["general"], row["grocery"])
    return out


DENVER = "0820000"
# Greenwood Village ($2 a month at $250+, co-gv-opt) and Glendale ($5 a month over $750,
# co-glendale-opt) also levy an OPT, but neither city covers most of any ZCTA (Greenwood Village
# peaks at 44% of 80111, Glendale at 34% of 80246), so under the majority-place rule no ZCTA gets
# them. Their sources stay listed for the note.


def _flat(amount):
    return {s: amount for s in ("single", "mfj", "hoh")}


def income(ctx):
    if not ctx.place_names(STATE).get(DENVER, "").startswith("Denver"):
        raise ValueError("CO: place 0820000 is not Denver")
    j = {
        "CO-denver-opt": {
            "name": "Denver occupational privilege tax",
            "state": STATE, "level": "city", "base": "wages",
            "flat": _flat(69.0), "minBase": _flat(6000.0), "source": "co-denver-opt", "situs": "work",
            "note": "$5.75 a month per worker in any month they earn $500 or more working in Denver, shown as 12 months for one worker (a two-earner couple pays it twice). The $500 monthly test is approximated as $6,000 a year.",
        },
    }
    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p and p.geoid == DENVER:
            assign[z] = ["CO-denver-opt"]
    return j, assign
