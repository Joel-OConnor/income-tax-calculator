"""
Price areas and sales tax for build_col.py.

Price areas: BEA regional price parities for 2024 by metropolitan statistical area (MARPP), with the
nonmetropolitan part of each state (PARPP) for every county outside a metro area. Counties are put
in metro areas with OMB's July 2023 delineation (list1_2023.xlsx), the one BEA uses. Connecticut's
ZCTAs are placed by town, since OMB now uses planning regions and the 2020 relationship files use
the old counties. BEA has no nonmetro figure for Delaware, so Sussex County takes Delaware's metro
part (PARPP 10998) as an area of its own.

Sales tax: the combined state and local rate for every ZCTA comes from localtax/build_localtax.py
(generated/localtax.json). Averages for states, price areas and the nation are weighted by each
ZCTA's population (ACS 2020-2024, table B01003).

Urban share: how much of each ZCTA's population lives in a 2020 Census urban area, and how big its
main urban area is, for the survey's spending by population size of area (urban_shares).
"""

import csv
import io
import json
import zipfile
from collections import defaultdict
from pathlib import Path

import re

import openpyxl

HERE = Path(__file__).parent
RAW = HERE / "raw"
YEAR = "2024"
LINES = {"1": "allItems", "2": "goods", "3": "rents", "4": "utilities", "5": "otherServices"}

# The 2020 ZCTA relationship files use Connecticut's eight old counties; OMB's 2023 list uses the
# nine planning regions that replaced them. CT ZCTAs are placed by town instead (ct_zcta_areas). This
# is only the fallback for a town HUD's list does not have: each old county goes to the metro area
# holding most of it.
CT_OLD_COUNTY = {
    "09001": "14860",  # Fairfield -> Bridgeport-Stamford-Danbury
    "09003": "25540",  # Hartford -> Hartford-West Hartford-East Hartford
    "09005": None,  # Litchfield -> Northwest Hills planning region, micropolitan (Torrington): nonmetro
    "09007": "25540",  # Middlesex -> Lower Connecticut River Valley region, in the Hartford metro
    "09009": "35300",  # New Haven -> New Haven
    "09011": "35980",  # New London -> Norwich-New London-Willimantic
    "09013": "25540",  # Tolland -> Capitol region, Hartford metro
    "09015": None,  # Windham -> Northeastern Connecticut region, micropolitan (Putnam): nonmetro
}

# States where BEA's nonmetro price level is 0 but some county is outside every metro area. Delaware's
# Sussex County is the Seaford micropolitan area, so it takes Delaware's metro part instead:
# state -> (PARPP code, price area key, name).
NONMETRO_STANDIN = {"DE": ("10998", "MP-DE", "Delaware metro")}


def _bea(name, member):
    """{GeoFIPS: (name, {line: value})} for YEAR from a BEA regional zip."""
    with zipfile.ZipFile(RAW / name) as zf:
        text = zf.read(member).decode("latin-1")
    out = {}
    reader = csv.reader(io.StringIO(text))
    head = next(reader)
    col = head.index(YEAR)
    for row in reader:
        if len(row) <= col or row[4].strip() not in LINES:
            continue
        fips = row[0].strip().strip('"').strip()
        try:
            value = float(row[col])
        except ValueError:
            continue
        name_, values = out.setdefault(fips, (row[1].strip(), {}))
        values[LINES[row[4].strip()]] = value
    return out


def price_areas(state_fips):
    """(areas, county_area, unitedStates). areas: {code: {name, allItems, goods, ...}}; county_area: {county FIPS: code}."""
    marpp = _bea("MARPP.zip", "MARPP_MSA_2008_2024.csv")
    parpp = _bea("PARPP.zip", "PARPP_PORT_2008_2024.csv")
    us = marpp["00000"][1]

    sheet = openpyxl.load_workbook(RAW / "list1_2023.xlsx", read_only=True).worksheets[0]
    county_area = {}
    for r in sheet.iter_rows(min_row=4, values_only=True):
        if not r or not r[0] or r[4] != "Metropolitan Statistical Area":
            continue
        cbsa, sfips, cfips = str(r[0]), str(r[9]).zfill(2), str(r[10]).zfill(3)
        if cbsa in marpp:
            county_area[sfips + cfips] = cbsa
    for old, cbsa in CT_OLD_COUNTY.items():
        if cbsa:
            county_area[old] = cbsa

    areas = {}
    for code, (name, values) in marpp.items():
        if code in ("00000", "00999"):
            continue
        areas[code] = {"name": re.sub(r"\s*\(?Metropolitan Statistical Area\)?", "", name).strip(" *"), **values}
    standins = {parpp_code: (key, label) for parpp_code, key, label in NONMETRO_STANDIN.values()}
    for code, (name, values) in parpp.items():
        if code in standins:
            key, label = standins[code]
            areas[key] = {"name": label, **values}
        elif code.endswith("999") and code[:2] in state_fips and values.get("allItems", 0) > 0:
            st = state_fips[code[:2]]
            areas[f"NM-{st}"] = {"name": f"{name.replace(' (Nonmetropolitan Portion)', '').strip(' *')} outside metro areas", **values}
    return areas, county_area, us


def nonmetro_area(state, areas):
    """The price area for a ZIP outside every metro area in this state."""
    if f"NM-{state}" in areas:
        return f"NM-{state}"
    if state in NONMETRO_STANDIN:
        return NONMETRO_STANDIN[state][1]
    raise SystemExit(f"BEA has no nonmetro price level for {state}: add it to NONMETRO_STANDIN in prices.py")


def ct_zcta_areas(county_area):
    """{ZCTA: price area} for Connecticut, from the town holding the most land in each ZCTA.

    The 2020 relationship file codes towns as 09 + old county + town code; HUD's FY27 FMR list codes
    the same towns as 09 + planning region + the same town code. The planning region's metro area
    comes from OMB's 2023 list (in county_area); a micropolitan region is nonmetro. A town HUD does
    not list falls back to its old county (CT_OLD_COUNTY).
    """
    sheet = openpyxl.load_workbook(RAW / "FY27_FMRs.xlsx", read_only=True).worksheets[0]
    it = sheet.iter_rows(values_only=True)
    fips = next(it).index("fips")
    town_region = {}
    for r in it:
        code = str(r[fips] or "")
        if len(code) == 10 and code.startswith("09"):
            town_region[code[5:]] = code[:5]

    best = {}
    with open(RAW / "geo" / "tab20_zcta520_cousub20_natl.txt", encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        idx = {h: i for i, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            zcta, town = p[idx["GEOID_ZCTA5_20"]], p[idx["GEOID_COUSUB_20"]]
            if not zcta or not town.startswith("09"):
                continue
            land = int(p[idx["AREALAND_PART"]] or 0)
            if zcta not in best or land > best[zcta][0]:
                best[zcta] = (land, town)

    out, fallback = {}, []
    for zcta, (_, town) in best.items():
        region = town_region.get(town[5:])
        if region:
            out[zcta] = county_area.get(region, "NM-CT")
        else:
            out[zcta] = county_area.get(town[:5], "NM-CT")
            fallback.append(zcta)
    if fallback:
        print(f"  Connecticut: {len(fallback)} ZCTAs placed by old county, town not in HUD's list: {fallback}")
    return out


def area_of(county_fips, county_area, state_fips):
    if county_fips in county_area:
        return county_area[county_fips]
    return f"NM-{state_fips[county_fips[:2]]}"


def zcta_population():
    out = {}
    with open(RAW / "geo" / "acsdt5y2024-b01003.dat") as f:
        next(f)
        for line in f:
            geo, est, _ = line.rstrip("\n").split("|")
            if geo.startswith("860Z200US"):
                out[geo[-5:]] = max(0, int(est))
    return out


def weighted_rates(rows):
    """Population-weighted mean of [(pop, general, grocery)], plain mean when nobody lives there."""
    total = sum(p for p, _, _ in rows)
    if total == 0:
        n = len(rows) or 1
        return {"general": round(sum(g for _, g, _ in rows) / n, 3), "grocery": round(sum(f for _, _, f in rows) / n, 3)}
    return {
        "general": round(sum(p * g for p, g, _ in rows) / total, 3),
        "grocery": round(sum(p * f for p, _, f in rows) / total, 3),
    }


def sales_averages(sales, zcta_state, zcta_area, pop):
    by_state, by_area, everyone = defaultdict(list), defaultdict(list), []
    for z, (g, f) in sales.items():
        row = (pop.get(z, 0), g, f)
        everyone.append(row)
        if z in zcta_state:
            by_state[zcta_state[z]].append(row)
        if z in zcta_area:
            by_area[zcta_area[z]].append(row)
    return (
        weighted_rates(everyone),
        {k: weighted_rates(v) for k, v in sorted(by_state.items())},
        {k: weighted_rates(v) for k, v in sorted(by_area.items())},
    )


def load_localtax():
    path = HERE / "generated" / "localtax.json"
    if not path.exists():
        raise SystemExit("generated/localtax.json is missing: run localtax/build_localtax.py first")
    return json.loads(path.read_text())


# Upper bounds of the survey's urban size classes (Table 2400): under 100,000, 100,000 to 249,999,
# 250,000 to 999,999, 1,000,000 to 2,499,999, 2,500,000 to 4,999,999, and 5,000,000 or more.
URBAN_SIZES = [100_000, 250_000, 1_000_000, 2_500_000, 5_000_000]


def urban_shares(pop):
    """{zcta: (percent of people in an urban area, size class 0-5 of its main urban area)}.

    The Census 2020 urban area to ZCTA file gives only land, so people are estimated the way places
    are elsewhere here: each urban area's 2020 population spread evenly over its land, capped at the
    ZCTA's population. A dense core holds more people than its area's average, so the share is never
    below the share of the ZCTA's land that is urban. The main urban area is the one holding most of
    those people. A ZCTA with no urban land is 0% urban.
    """
    sheet = openpyxl.load_workbook(RAW / "2020_Census_ua_list_all.xlsx", read_only=True, data_only=True).worksheets[0]
    areas = {}
    for r in list(sheet.iter_rows(values_only=True))[1:]:
        if r[0] and r[4]:
            areas[str(r[0]).zfill(5)] = (int(r[2]), int(r[4]))
    people = defaultdict(lambda: defaultdict(float))
    land, urban_land = {}, defaultdict(int)
    with open(RAW / "tab20_ua20_zcta520_natl.txt", encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        idx = {h: i for i, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            ua, z = p[idx["GEOID_UA_20"]], p[idx["GEOID_ZCTA5_20"]]
            if not ua or not z or ua not in areas:
                continue
            ua_pop, ua_land = areas[ua]
            part = int(p[idx["AREALAND_PART"]] or 0)
            people[z][ua] += ua_pop * part / ua_land
            land[z] = int(p[idx["AREALAND_ZCTA5_20"]] or 0)
            urban_land[z] += part
    out = {}
    for z, parts in people.items():
        main = max(parts, key=parts.get)
        size = sum(1 for bound in URBAN_SIZES if areas[main][0] >= bound)
        total = pop.get(z, 0)
        land_share = urban_land[z] / land[z] if land.get(z) else 1.0
        share = min(1.0, max(land_share, sum(parts.values()) / total)) if total else 1.0
        out[z] = (round(100 * share), size)
    return out
