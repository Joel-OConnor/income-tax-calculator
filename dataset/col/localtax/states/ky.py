"""Kentucky: no local sales tax (simple.py). Counties and cities levy occupational license
taxes on wages earned there, so someone who lives and works in the same place pays them.

Counties: the Kentucky Association of Counties' 2026 table (87 of 120 counties, as of January
2026). No state agency publishes a statewide list; KACo is the counties' own association.
Matched to FIPS by name (Census FIPS order files 'Mc' counties before 'Ma', so code order
would be wrong). Overrides from official payroll sources:
  - Jefferson (Louisville Metro): 2.20% for residents (1.45% Metro and transit plus 0.75% for
    the Jefferson County school board), per the USDA National Finance Center's 2026 Kentucky
    county withholding bulletin. KACo's 1.25% is the Metro base rate alone.
  - Kenton: 0.6997% capped at the Social Security wage base ($184,500), per Kenton County's 2026
    occupational license guide and the NFC bulletin.
  - Boone: 0.80% capped at $79,494, plus a 0.15% senior citizen and mental health tax capped at
    $16,666 ($25 a year), per the NFC bulletin.

Cities, only where an official source gives the 2026 rate:
  - NFC 2026 Kentucky city withholding bulletin: Bowling Green 2.00%, Covington 2.45% and Florence
    2.00% (both capped at $184,500), Frankfort 1.95%, Owensboro 1.78%, Paducah 2.00%, Richmond 2.00%.
  - City pages: Elizabethtown 1.95% (since 2024), Ashland 2.375% (from Jan 1 2026).
  - Kenton County's 2026 guide: the payroll rates and wage caps of its 16 taxing cities.
A ZCTA gets the county and city taxes most of its residents pay, estimated from ACS 2024
population (`resident_by_rate` and `resident_estimate` in nd.py), not the ones covering most of
its land: Kentucky city ZIPs reach far into farmland (Bowling Green is under a fifth of 42101's
land but most of its residents). Where nobody is estimated to live, the land rule decides.

Stacking: KRS 68.197(7) lets people in counties of 30,000 or more credit their city license fee
against the county fee, except in counties whose tax was approved by public question (KRS
68.197(10), the Northern Kentucky counties with wage caps). So in Warren, Daviess, Franklin,
McCracken, Madison, Hardin and Boyd, where each city's rate is above the county's, the county
tax is fully offset for city residents and only the city tax is applied. In Kenton (the guide
says Covington wages are also subject to the county tax) and Boone, city and county stack.
Lexington-Fayette is a merged government, so its 2.25% is the whole tax.
"""

import re

from ctx import TAX, norm, pdf_text
from states.nd import resident_by_rate

STATE = "KY"

SOURCES = {
    "ky-kaco-2026": {
        "name": "Kentucky Association of Counties, 2026 county occupational tax rates",
        "url": "https://kaco.org/media/7051/2026-databrief-occupationaltaxes.pdf",
    },
    "ky-nfc-county-2026": {
        "name": "USDA National Finance Center, Kentucky county (local) income tax withholding, 2026",
        "url": "https://help.nfc.usda.gov/bulletins/2026/1769795900.htm",
    },
    "ky-nfc-city-2026": {
        "name": "USDA National Finance Center, Kentucky city (local) income tax withholding, 2026",
        "url": "https://help.nfc.usda.gov/bulletins/2026/1769804374.htm",
    },
    "ky-kenton-guide-2026": {
        "name": "Kenton County, Kenton County and Cities occupational business license guide (2026 rates)",
        "url": "https://www.kentoncountyky.gov/DocumentCenter/View/3321/Kenton-County-and-Cities-Occupational-Business-License-Guide",
    },
    "ky-elizabethtown": {
        "name": "City of Elizabethtown, business licenses (occupational license tax)",
        "url": "https://www.elizabethtownky.org/government/departments/finance/business_licenses.php",
    },
    "ky-ashland": {
        "name": "City of Ashland, occupational license fee",
        "url": "https://www.ashlandky.gov/business/business_licenses/occupational_license_fee.php",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which city and county most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "ky-krs-68-197": {
        "name": "KRS 68.197, county occupational license fees (city fee credit)",
        "url": "https://apps.legislature.ky.gov/law/statutes/statute.aspx?id=54832",
    },
}

NOTES = [
    "87 counties and many cities tax wages earned there, usually 0.5% to 2.5%; Louisville residents pay 2.2% and Lexington 2.25%.",
    "City taxes (often 1% to 2.5% more) are included for cities with an official 2026 rate (Bowling Green, Owensboro, Paducah, Frankfort, Richmond, Elizabethtown, Ashland, Florence and the Kenton County cities) on ZIPs where most residents live in the city, estimated from Census population; other cities such as Fort Thomas, Newport, Georgetown and Hopkinsville are left out.",
    "These taxes are owed where you work, so they follow the work ZIP when one is given. Louisville Metro charges non-residents 1.45%, and its residents owe nothing on pay for work outside it.",
    "Where state law lets city tax be credited against county tax, only the city tax is counted; school board occupational taxes outside Louisville are left out, so treat Kentucky local tax as an estimate.",
]

SS_WAGE_BASE = 184500  # 2026 OASDI wage base, the 'FICA cap' in the Kenton guide and NFC bulletins

COUNTY_OVERRIDES = {
    "Jefferson": {"rate": 0.022, "nonresidentRate": 0.0145, "source": "ky-nfc-county-2026",
                  "name": "Louisville Metro occupational tax",
                  "note": "1.45% Metro and transit plus 0.75% school board for residents working in Louisville Metro, 1.45% for non-residents; residents owe nothing on pay for work outside it"},
    "Kenton": {"rate": 0.006997, "wageCap": SS_WAGE_BASE, "source": "ky-kenton-guide-2026"},
    "Boone": {"rate": 0.008, "wageCap": 79494, "source": "ky-nfc-county-2026"},
    "Fayette": {"name": "Lexington-Fayette Urban County occupational tax"},
}
EXTRA_COUNTY = {
    # (county, id suffix): jurisdiction
    ("Boone", "senior"): {
        "name": "Boone County senior citizen and mental health tax",
        "rate": 0.0015,
        "wageCap": 16666,
        "source": "ky-nfc-county-2026",
    },
}

# (city, county, rate, wage cap or None, source)
CITIES = [
    ("Bowling Green", "Warren", 0.02, None, "ky-nfc-city-2026"),
    ("Owensboro", "Daviess", 0.0178, None, "ky-nfc-city-2026"),
    ("Frankfort", "Franklin", 0.0195, None, "ky-nfc-city-2026"),
    ("Paducah", "McCracken", 0.02, None, "ky-nfc-city-2026"),
    ("Richmond", "Madison", 0.02, None, "ky-nfc-city-2026"),
    ("Florence", "Boone", 0.02, SS_WAGE_BASE, "ky-nfc-city-2026"),
    ("Elizabethtown", "Hardin", 0.0195, None, "ky-elizabethtown"),
    ("Ashland", "Boyd", 0.02375, None, "ky-ashland"),
]
# Kenton County guide, '2026 occupational license fee breakdown' (16 rows).
KENTON_CITIES = [
    ("Bromley", 0.01, None),
    ("Covington", 0.0245, SS_WAGE_BASE),
    ("Crescent Springs", 0.01, None),
    ("Crestview Hills", 0.0115, SS_WAGE_BASE),
    ("Edgewood", 0.01, None),
    ("Elsmere", 0.0125, None),
    ("Erlanger", 0.015, None),
    ("Fort Mitchell", 0.0125, None),
    ("Fort Wright", 0.0099, SS_WAGE_BASE),
    ("Independence", 0.0125, None),
    ("Lakeside Park", 0.01, None),
    ("Ludlow", 0.02, None),
    ("Park Hills", 0.015, None),
    ("Ryland Heights", 0.01, None),
    ("Taylor Mill", 0.02, None),
    ("Villa Hills", 0.015, None),
]
# Counties of 30,000+ where the city fee is credited against the county fee (KRS 68.197(7)).
CREDIT_COUNTIES = {"Warren", "Daviess", "Franklin", "McCracken", "Madison", "Hardin", "Boyd"}


def kaco_rates() -> dict[str, float | None]:
    """{county name: payroll rate or None} from the KACo three-column table."""
    text = pdf_text(TAX / "KY_kaco_occupational_2026.pdf")
    text = text[text.index("2026 County Occupational Tax Rates") :]
    out = {}
    for m in re.finditer(r"([A-Z][A-Za-z]+(?: [A-Z][A-Za-z]+)?)\s+(\d\.\d\d%|N/A)", text):
        out[m.group(1)] = None if m.group(2) == "N/A" else float(m.group(2)[:-1]) / 100
    if len(out) != 120 or sum(v is not None for v in out.values()) != 87:
        raise ValueError(f"KY: KACo table parsed {len(out)} counties, {sum(v is not None for v in out.values())} taxing")
    return out


def income(ctx):
    by_name = ctx.county_by_name(STATE)
    rates = kaco_rates()
    jurisdictions, county_ids, missed = {}, {}, []
    for county, rate in rates.items():
        g = by_name.get(norm(county))
        if g is None:
            missed.append(county)
            continue
        if rate is None:
            continue
        jid = f"KY-{norm(county)}"
        j = {
            "name": f"{county} County occupational tax",
            "state": STATE,
            "level": "county",
            "base": "wages",
            "rate": rate,
            "source": "ky-kaco-2026",
            "situs": "work",
        }
        j.update(COUNTY_OVERRIDES.get(county, {}))
        jurisdictions[jid] = j
        county_ids[g] = [jid]
        for (c, suffix), extra in EXTRA_COUNTY.items():
            if c == county:
                xid = f"KY-{norm(county)}-{suffix}"
                jurisdictions[xid] = {"state": STATE, "level": "county", "base": "wages", "situs": "work", **extra}
                county_ids[g].append(xid)
    if missed:
        raise ValueError(f"KY: counties not matched: {missed}")

    places = ctx.place_names(STATE)
    city_rows = CITIES + [(c, "Kenton", r, cap, "ky-kenton-guide-2026") for c, r, cap in KENTON_CITIES]
    city_ids, credit_places = {}, set()
    for city, county, rate, cap, source in city_rows:
        hits = [g for g, n in places.items() if norm(n) == norm(city)]
        if len(hits) != 1:
            missed.append((city, hits))
            continue
        jid = f"KY-city-{norm(city)}"
        jurisdictions[jid] = {
            "name": f"{city} occupational tax",
            "state": STATE,
            "level": "city",
            "base": "wages",
            "rate": rate,
            **({"wageCap": cap} if cap else {}),
            "source": source,
            "situs": "work",
        }
        city_ids[hits[0]] = jid
        if county in CREDIT_COUNTIES:
            if rate < rates[county]:
                raise ValueError(f"KY: {city} rate below {county} County's, credit would not offset it")
            credit_places.add(hits[0])
    if missed:
        raise ValueError(f"KY: cities not matched to one Census place: {missed}")

    def rate_of(county: str, pid: str | None) -> tuple:
        ids = [] if pid in credit_places else list(county_ids.get(county, []))
        if pid in city_ids:
            ids.append(city_ids[pid])
        return tuple(ids)

    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        land = rate_of(ctx.county(z).geoid, p.geoid if p else None)
        ids = resident_by_rate(ctx, STATE, z, rate_of, land)
        if ids:
            assign[z] = list(ids)
    used = {i for ids in assign.values() for i in ids}
    unused = sorted(set(jurisdictions) - used)
    if unused:
        print(f"  KY: covering no ZCTA: {unused}")
    return {k: v for k, v in jurisdictions.items() if k in used}, assign
