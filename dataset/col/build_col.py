"""Builds the cost-of-living data from the official files in raw/ and the
hand-curated figures in manual.json. Writes generated/col.json (state and
national figures, sent to the browser) and generated/zips.json (rent and
place name by ZIP code, looked up on the server).

    python build_col.py

Needs openpyxl. The raw files are listed in README.md with where to get them.
`npm run build:data` then validates the output and copies it into dist/.
"""

import csv
import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path

import openpyxl

from prices import (
    area_of, ct_zcta_areas, load_localtax, nonmetro_area, price_areas, sales_averages, urban_shares, weighted_rates,
    zcta_population,
)
from property import AREA, STATE, property_tax

HERE = Path(__file__).parent
RAW = HERE / "raw"
OUT = HERE / "generated"

manual = json.loads((HERE / "manual.json").read_text())
NAMES = manual["stateNames"]
STATES = set(NAMES)
PRICE_MONTH = manual["inflation"]["priceMonth"]


def rows(name):
    sheet = openpyxl.load_workbook(RAW / name, read_only=True, data_only=True).worksheets[0]
    return [list(r) for r in sheet.iter_rows(values_only=True)]


# ---------- Inflation ----------

cpi = manual["inflation"]
CE_FACTOR = cpi["cpiU"][PRICE_MONTH] / cpi["cpiU"]["2025"]


def daycare_factor(year):
    return cpi["dayCare"][PRICE_MONTH] / cpi["dayCare"][str(year)]


def monthly(annual, factor=1.0):
    return round(annual * factor / 12, 2)


# ---------- BLS Consumer Expenditure Survey, 2025 ----------


def ce_means(table):
    """Maps each item to its row of means, keeping the order items appear in."""
    out = []
    label = None
    for r in table:
        first = r[0].strip() if isinstance(r[0], str) else r[0]
        if first and first not in ("Mean", "SE", "RSE", "Share"):
            label = first
        elif first == "Mean" and label:
            out.append((label, [float(v) for v in r[1:] if v is not None]))
    return out


def find(means, label, after=None):
    """The means for `label`, taking the first match after the item `after`."""
    start = 0
    if after:
        start = next(i for i, (l, _) in enumerate(means) if l.startswith(after))
    for l, values in means[start:]:
        if l.startswith(label):
            return values
    raise KeyError(label)


size_table = rows("cu-size-2025.xlsx")
quintile_table = rows("cu-income-quintiles-before-taxes-2025.xlsx")
detail_table = rows("cu-all-detail-2025.xlsx")
size = ce_means(size_table)
quintile = ce_means(quintile_table)


def people(table):
    for r in table:
        if r[0] == "People":
            return [float(v) for v in r[1:] if v is not None]
    raise KeyError("People")


size_people = people(size_table)  # all, one, two or more, two, three, four, five or more
quintile_people = people(quintile_table)  # all, Q1..Q5

detail = {}
label = None
for r in detail_table:
    first = r[0].strip() if isinstance(r[0], str) else r[0]
    if first and first not in ("Mean", "SE", "RSE", "Share"):
        label = re.sub(r"\s*\[[A-Z]\]$", "", first)
    elif first == "Mean" and label and label not in detail and isinstance(r[1], (int, float)):
        detail[label] = float(r[1])
internet = detail["Computer information services (internet)"]
other_household_all = find(size, "Other household expenses")[0]
internet_share = internet / other_household_all

# Each budget line built from the survey, as the items that make it up.
# (label, the item it sits under when the label repeats, weight)
SPENDING = {
    "dining": [("Food away from home", None, 1)],
    "alcohol": [("Alcoholic beverages", None, 1)],
    "phone": [("Telephone services", None, 1)],
    "gasoline": [("Gasoline and other fuels", "Transportation", 1)],
    "vehicleUpkeep": [
        ("Maintenance and repairs", "Other vehicle expenses", 1),
        ("Vehicle rental, leases, licenses", None, 1),
    ],
    "vehicleInsurance": [("Vehicle insurance", None, 1)],
    "vehiclePurchase": [
        ("Vehicle purchases (net outlay)", None, 1),
        ("Vehicle finance charges", None, 1),
    ],
    "transit": [("Public and other transportation", None, 1)],
    "health": [
        ("Medical services", "Healthcare", 1),
        ("Drugs", "Healthcare", 1),
        ("Medical supplies", "Healthcare", 1),
    ],
    # Other household expenses includes internet service, which is its own line here.
    "household": [
        ("Housekeeping supplies", None, 1),
        ("Household furnishings and equipment", None, 1),
        ("Other household expenses", None, 1 - internet_share),
    ],
    "personal": [
        ("Apparel and services", None, 1),
        ("Personal care products and services", None, 1),
    ],
    "entertainment": [("Entertainment", None, 1)],
    "lifeInsurance": [("Life and other personal insurance", None, 1)],
    # Only used for owners, whose rent line becomes utilities alone. Telephone is in its own line.
    "utilities": [
        ("Natural gas", None, 1),
        ("Electricity", None, 1),
        ("Fuel oil and other fuels", None, 1),
        ("Water and other public services", None, 1),
    ],
}

# Owners only: insuring, repairing and keeping up the home they live in. Property management,
# ground rent and parking are left out: they are condo and HOA fees that only some owners pay.
owner_extras = detail["Property management and security"] + detail["Ground rent"] + detail["Parking"]
owner_upkeep_all = detail["Maintenance, repairs, insurance, and other expenses"]
SPENDING["homeUpkeep"] = [
    ("Maintenance, repairs, insurance, and other expenses", "Owned dwellings", 1 - owner_extras / owner_upkeep_all)
]
# Lines spent only by homeowners, so each table's mean is divided by its share of homeowners.
OWNER_ONLY = {"homeUpkeep"}
insurance_share = detail["Homeowners insurance"] / (owner_upkeep_all - owner_extras)


def homeowners(table):
    """Share of consumer units that own their home, in each column."""
    for r in table:
        if r[0] == "Homeowner":
            return [float(v) / 100 for v in r[1:] if v is not None]
    raise KeyError("Homeowner")


size_owners = homeowners(size_table)
quintile_owners = homeowners(quintile_table)

# What homeowners spend on energy, water and trash for the home they live in, over what every
# household spends on the same things (renters whose rent covers utilities pull that average down).
OWNER_UTILITIES = [
    "Natural gas (owned home)", "Electricity (owned home)", "Fuel oil (owned home)",
    "Coal, wood, and other fuels (owned home)", "Gas, bottled/tank (owned home)",
    "Water/sewer maintenance (owned home)", "Trash/garbage collection (owned home)", "Septic tank cleaning (owner)",
]
owner_utilities = sum(detail[k] for k in OWNER_UTILITIES) / size_owners[0]


def total(means, parts, column):
    return sum(find(means, label, after)[column] * weight for label, after, weight in parts)


# Size columns: one person, two, three, four, five or more.
SIZE_COLUMNS = [1, 3, 4, 5, 6]
units = next(r for r in size_table if isinstance(r[0], str) and r[0].startswith("Number of consumer units"))
size_units = [float(units[c + 1]) for c in SIZE_COLUMNS]


def non_decreasing(values, weights):
    """Pool-adjacent-violators: the closest non-decreasing series, weighted by households."""
    blocks = [[v, w, 1] for v, w in zip(values, weights)]
    i = 0
    while i < len(blocks) - 1:
        if blocks[i][0] > blocks[i + 1][0]:
            a, b = blocks[i], blocks[i + 1]
            w = a[1] + b[1]
            blocks[i : i + 2] = [[(a[0] * a[1] + b[0] * b[1]) / w, w, a[2] + b[2]]]
            i = max(i - 1, 0)
        else:
            i += 1
    return [v for v, _, n in blocks for _ in range(n)]


raw_by_size = {
    key: [total(size, parts, c) / (size_owners[c] if key in OWNER_ONLY else 1) for c in SIZE_COLUMNS]
    for key, parts in SPENDING.items()
}
utilities_factor = owner_utilities / total(size, SPENDING["utilities"], 0)
by_size = {
    key: [monthly(v, CE_FACTOR) for v in non_decreasing(values, size_units)]
    for key, values in raw_by_size.items()
}
smoothed = sorted(k for k in raw_by_size if [monthly(v, CE_FACTOR) for v in raw_by_size[k]] != by_size[k])

# How a budget level differs from the average: the quintile's spending over
# the average's, each first divided by the square root of its household size
# so that bigger households in the higher quintiles do not count as richer.
LEVEL_QUINTILE = {"basic": 2, "moderate": 3, "comfortable": 4}
level_ratio = {}
for level, q in LEVEL_QUINTILE.items():
    level_ratio[level] = {}
    for key, parts in SPENDING.items():
        owner = key in OWNER_ONLY
        quint = total(quintile, parts, q) / (quintile_owners[q] if owner else 1) / math.sqrt(quintile_people[q])
        avg = total(quintile, parts, 0) / (quintile_owners[0] if owner else 1) / math.sqrt(quintile_people[0])
        level_ratio[level][key] = quint / avg
# A higher level never spends less on a line: where a fifth's ratio dips below the one under it
# (homeowners' upkeep per equivalent person is flat across the middle fifths), the two are pooled.
pooled = []
for key in SPENDING:
    levels = list(LEVEL_QUINTILE)
    smooth = non_decreasing([level_ratio[l][key] for l in levels], [1] * len(levels))
    if smooth != [level_ratio[l][key] for l in levels]:
        pooled.append(key)
    for l, v in zip(levels, smooth):
        level_ratio[l][key] = round(v, 4)

spending = {
    "cites": ["bls-ce-size", "bls-ce-quintile", "bls-ce-detail"],
    "confidence": "primary",
    "section": "Table 1400 (size of consumer unit), Table 1101 (quintiles of income), Table 2500 (all consumer units, detail)",
    "year": 2025,
    "people": [size_people[c] for c in SIZE_COLUMNS],
    "bySize": by_size,
    "internet": monthly(internet, CE_FACTOR),
    "levelRatio": level_ratio,
    "owner": {"utilitiesFactor": round(utilities_factor, 4), "insuranceShare": round(insurance_share, 4)},
    "note": (
        f"Monthly, in {PRICE_MONTH} dollars: 2025 annual means times {CE_FACTOR:.5f} (CPI-U) over 12. "
        f"Household sizes are one to five or more people. Where a bigger household spent less, "
        f"neighboring sizes are averaged (weighted by households) so the figure never falls as the "
        f"household grows: {', '.join(smoothed)}. Internet is the all-households mean, "
        f"taken out of other household expenses at its share of that item ({internet_share:.4f}). "
        f"Level ratios compare the second, third and fourth income quintiles to all households, "
        f"each divided by the square root of its average household size, and pooled where a higher "
        f"level came out below a lower one: {', '.join(pooled) or 'none'}. homeUpkeep is homeowners' "
        f"maintenance, repairs, insurance and other expenses without property management, ground rent and "
        f"parking ({1 - owner_extras / owner_upkeep_all:.4f} of the item), divided by each column's share of "
        f"homeowners so it is per owner; insurance is {insurance_share:.4f} of it. owner.utilitiesFactor is "
        f"what homeowners spend on utilities for their home (the detail table's owned-home items over the "
        f"{size_owners[0]:.0%} who own) over the all-household mean of the utilities line."
    ),
}

# ---------- Spending by area type and size, Table 2400 ----------

# How much more or less households outside urban areas, and in urban areas of each size, spend on
# getting around than all households. Car insurance only takes the urban or rural difference, since
# the state's own insurance prices already set its level.
area_table = rows("cu-population-area-size-2025.xlsx")
by_area = ce_means(area_table)
TRANSPORT = ["gasoline", "vehicleUpkeep", "vehicleInsurance", "vehiclePurchase", "transit"]
AREA_RURAL, AREA_URBAN, AREA_SIZES = 1, 2, [3, 4, 5, 6, 7, 8]


def area_factor(key, column):
    return round(total(by_area, SPENDING[key], column) / total(by_area, SPENDING[key], 0), 4)


def urban_factors(column):
    out = {k: area_factor(k, column) for k in TRANSPORT}
    out["vehicleInsurance"] = area_factor("vehicleInsurance", AREA_URBAN)
    return out


transport = {
    "cites": ["bls-ce-area-size", "census-ua-zcta", "census-ua-list"],
    "confidence": "primary",
    "section": "Table 2400 (population size of area of residence), 2025",
    "year": 2025,
    "rural": {k: area_factor(k, AREA_RURAL) for k in TRANSPORT},
    "urban": [urban_factors(c) for c in AREA_SIZES],
    "note": (
        "Spending of households outside urban areas, and in urban areas of under 100,000, 100,000 to 249,999, "
        "250,000 to 999,999, 1 to 2.5 million, 2.5 to 5 million and 5 million or more people, over all households'. "
        "Car insurance uses the all-urban column for every size. A ZIP mixes the urban and rural factors by the "
        "share of its people in a 2020 Census urban area (ZIP table urbanPct and urbanSize); see prices.py. "
        "The survey's urban areas use its own (2010-based) definition, so the 2020 areas are a close stand-in."
    ),
}

# ---------- Gasoline prices by state, EIA SEDS ----------

GAS_YEAR = "2024"
gas_price = {}
with open(RAW / "eia_seds_pr_all.csv", encoding="utf-8-sig") as f:
    reader = csv.reader(f)
    head = next(reader)
    year_col = head.index(GAS_YEAR)
    for r in reader:
        if r[2] == "MGACD" and (r[1] in STATES or r[1] == "US"):
            gas_price[r[1]] = float(r[year_col])
gasoline = {
    "cites": ["eia-seds-prices"],
    "confidence": "primary",
    "section": f"MSN MGACD (motor gasoline, transportation sector, dollars per million Btu, taxes included), {GAS_YEAR}",
    "year": int(GAS_YEAR),
    "values": {st: round(gas_price[st] / gas_price["US"], 4) for st in sorted(STATES)},
    "note": (
        "Each state's average gasoline price, state and local fuel taxes included, over the U.S. average. "
        "Used as a ratio on the survey's national gasoline spending. Taxes changed in a few states after 2024 "
        "(Michigan's swap of sales tax for excise, Washington's increase), which this does not see."
    ),
}

# ---------- Home and renters insurance, NAIC 2023 ----------

home_ins = manual["homeInsurance"]
tenants = cpi["tenantsInsurance"]
renters_factor = tenants[PRICE_MONTH] / tenants[str(home_ins["year"])]
home_insurance = {
    "cites": home_ins["cites"] + ["bls-cpi-sehd"],
    "confidence": home_ins["confidence"],
    "section": home_ins["section"],
    "year": home_ins["year"],
    "countrywide": {"owners": home_ins["countrywide"][0], "renters": home_ins["countrywide"][1]},
    "owners": {st: v[0] for st, v in sorted(home_ins["values"].items())},
    "rentersMonthly": {st: monthly(v[1], renters_factor) for st, v in sorted(home_ins["values"].items())},
    "note": home_ins["note"] + f" rentersMonthly is the HO-4 average times {renters_factor:.4f} (CPI) over 12.",
}

# ---------- HUD Fair Market Rents, FY2027 ----------

fmr_rows = rows("FY27_FMRs.xlsx")
header = fmr_rows[0]
col = {name: i for i, name in enumerate(header)}
county_rows = defaultdict(list)  # 5-digit county FIPS -> rows (towns in New England)
area_states = defaultdict(set)
area_names = {}
state_fips = {}
for r in fmr_rows[1:]:
    st = r[col["stusps"]]
    if st not in STATES:
        continue
    state_fips[r[col["state"]]] = st
    county = r[col["fips"]][:5]
    rents = [r[col[f"fmr_{n}"]] for n in range(5)]
    county_rows[county].append(
        {
            "area": r[col["hud_area_code"]],
            "metro": r[col["metro"]] == 1,
            "pop": r[col["pop2024"]] or 0,
            "rents": rents,
            "county": r[col["countyname"]],
        }
    )
    area_states[r[col["hud_area_code"]]].add(st)
    area_names[r[col["hud_area_code"]]] = r[col["hud_area_name"]]


def weighted(entries):
    """Rents averaged over the entries by population, or plainly when none has a population."""
    weights = [e["pop"] for e in entries]
    if sum(weights) == 0:
        weights = [1] * len(entries)
    return [
        round(sum(e["rents"][n] * w for e, w in zip(entries, weights)) / sum(weights))
        for n in range(5)
    ]


county_fmr = {}
for fips, entries in county_rows.items():
    # A county's main HUD area is the one most of its people live in.
    by_area = defaultdict(int)
    for e in entries:
        by_area[e["area"]] += e["pop"]
    main = max(by_area, key=by_area.get)
    county_fmr[fips] = {
        "area": main,
        "metro": entries[0]["metro"],
        "rents": weighted(entries),
        "name": entries[0]["county"],
        "state": state_fips[fips[:2]],
    }

state_rent = {}
for st in sorted(STATES):
    entries = [e for f, es in county_rows.items() if state_fips[f[:2]] == st for e in es]
    state_rent[st] = weighted(entries)

rent = {
    "cites": ["hud-fmr", "hud-fmr-notice"],
    "confidence": "primary",
    "section": "FY27_FMRs.xlsx, fmr_0 to fmr_4",
    "fiscalYear": 2027,
    "values": state_rent,
    "note": (
        "Monthly gross rent (rent plus utilities except telephone) at the 40th percentile, "
        "studio to four bedrooms. HUD publishes no state figure, so each state's is the average "
        "of its counties (towns in New England) weighted by 2024 population."
    ),
}

# ---------- DOL National Database of Childcare Prices, 2022 ----------

AGES = ["INFANT", "TODDLER", "PRESCHOOL", "SCHOOLAGE"]
MIN_CHILDCARE_YEAR = 2020
nd = rows("NDCP2022-state-level-estimates-and-rankings.xlsx")
nd_col = {name: i for i, name in enumerate(nd[0])}
by_name = {v: k for k, v in NAMES.items()}
latest = {}
for r in nd[1:]:
    name = (r[nd_col["STATE_NAME"]] or "").strip()
    st = by_name.get(name)
    if not st:
        continue
    prices = [r[nd_col[f"MEDIAN_{a}_PRICE"]] for a in AGES]
    # Older prices are too far from today to inflate with a national index.
    if all(p is None for p in prices) or r[nd_col["STUDYYEAR"]] < MIN_CHILDCARE_YEAR:
        continue
    key = (st, r[nd_col["TYPE"]].strip().lower())
    year = r[nd_col["STUDYYEAR"]]
    if key not in latest or year > latest[key][0]:
        latest[key] = (year, prices)


def childcare_monthly(year, weekly):
    return None if weekly is None else round(weekly * 52 / 12 * daycare_factor(year), 2)


childcare_values = {}
for st in sorted(STATES):
    entry = {}
    for kind in ("center", "family"):
        if (st, kind) in latest:
            year, prices = latest[(st, kind)]
            entry[kind] = {"year": year, "monthly": [childcare_monthly(year, p) for p in prices]}
    if entry:
        childcare_values[st] = entry

national = {}
for kind in ("center", "family"):
    national[kind] = [
        round(statistics.median(v[kind]["monthly"][a] for v in childcare_values.values() if kind in v and v[kind]["monthly"][a] is not None), 2)
        for a in range(4)
    ]

missing = sorted(STATES - set(childcare_values))
childcare = {
    "cites": ["dol-ndcp", "dol-ndcp-report", "bls-cpi"],
    "confidence": "primary",
    "section": "State-level estimates, MEDIAN_INFANT_PRICE to MEDIAN_SCHOOLAGE_PRICE, latest year per state and type",
    "values": childcare_values,
    "nationalMedian": national,
    "note": (
        f"Median full-time weekly price, times 52 over 12, inflated from the survey year to {PRICE_MONTH} "
        f"with the CPI for day care and preschool. Ages: infant under 2, toddler 2, preschool 3 and 4, "
        f"school age 5 to 12. Prices are posted rates before any subsidy. Survey years before "
        f"{MIN_CHILDCARE_YEAR} are not used. A blank is filled from the median across states. "
        f"No data at all: {', '.join(missing) or 'none'}."
    ),
}

# ---------- The state and national file ----------

sources = dict(manual["sources"])
sources.update(
    {
        "bls-ce-size": {"name": "BLS Consumer Expenditure Surveys 2025, Table 1400: size of consumer unit", "url": "https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-size-2025.xlsx"},
        "bls-ce-quintile": {"name": "BLS Consumer Expenditure Surveys 2025, Table 1101: quintiles of income before taxes", "url": "https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-income-quintiles-before-taxes-2025.xlsx"},
        "bls-ce-detail": {"name": "BLS Consumer Expenditure Surveys 2025, Table 2500: all consumer units, detailed expenditures", "url": "https://www.bls.gov/cex/tables/calendar-year/mean/cu-all-detail-2025.xlsx"},
        "hud-fmr": {"name": "HUD FY2027 Fair Market Rents, county and town file", "url": "https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_FMRs.xlsx"},
        "bls-ce-area-size": {"name": "BLS Consumer Expenditure Surveys 2025, Table 2400: population size of area of residence", "url": "https://www.bls.gov/cex/tables/calendar-year/mean-item-share-average-standard-error/cu-population-area-size-2025.xlsx"},
        "census-ua-zcta": {"name": "Census 2020 urban area to ZCTA relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/ua/tab20_ua20_zcta520_natl.txt"},
        "census-ua-list": {"name": "Census 2020 urban areas list with population and land area", "url": "https://www2.census.gov/geo/docs/reference/ua/2020_Census_ua_list_all.xlsx"},
        "eia-seds-prices": {"name": "EIA State Energy Data System, prices and expenditures, all states (pr_all.csv), data through 2024", "url": "https://www.eia.gov/state/seds/sep_prices/total/csv/pr_all.csv"},
        "hud-fmr-notice": {"name": "Fair Market Rents for FY2027, 91 FR 56156 (September 1, 2026)", "url": "https://www.govinfo.gov/content/pkg/FR-2026-09-01/pdf/2026-17891.pdf"},
        "dol-ndcp": {"name": "DOL Women's Bureau, National Database of Childcare Prices, state-level estimates 2008-2022", "url": "https://www.dol.gov/sites/dolgov/files/WB/NDCP2022-state-level-estimates-and-rankings.xlsx"},
        "dol-ndcp-report": {"name": "National Database of Childcare Prices Technical Report (September 2024)", "url": "https://www.dol.gov/sites/dolgov/files/WB/National-Database-of-Childcare-Prices-Technical-Report.pdf"},
    }
)
food = dict(manual["food"])
ref = food["referenceFamily"]
food["stateFactor"] = {st: round(ref[st] / ref["mainland"], 4) for st in ("AK", "HI")}

col_out = {
    "schemaVersion": 5,
    "priceMonth": PRICE_MONTH,
    "sources": sources,
    "states": {st: NAMES[st] for st in sorted(STATES)},
    "rent": rent,
    "food": food,
    "foodAway": manual["foodAway"],
    "spending": spending,
    "transport": transport,
    "gasoline": gasoline,
    "childcare": childcare,
    "rpp": manual["rpp"],
    "autoInsurance": manual["autoInsurance"],
    "homeInsurance": home_insurance,
    "healthInsurance": manual["healthInsurance"],
}

# ---------- ZIP codes ----------


def census(name, kind):
    """Primary match for each ZCTA in a Census relationship file: the one sharing the most land."""
    best = {}
    with open(RAW / name, encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        idx = {h: i for i, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            zcta = p[idx["GEOID_ZCTA5_20"]]
            if not zcta:
                continue
            land = int(p[idx["AREALAND_PART"]] or 0)
            geoid = p[idx[f"GEOID_{kind}_20"]]
            if not geoid:  # the part of the ZCTA outside any place
                continue
            label = p[idx[f"NAMELSAD_{kind}_20"]]
            if zcta not in best or land > best[zcta][0]:
                best[zcta] = (land, geoid, label)
    return {z: (g, l) for z, (_, g, l) in best.items()}


def place_name(label):
    # "Boise City city" -> "Boise City", "Nashville-Davidson metropolitan government (balance)" -> "Nashville-Davidson"
    words = label.split()
    while len(words) > 1 and (words[-1].islower() or words[-1].startswith("(") or words[-1] == "CDP"):
        words.pop()
    return " ".join(words)


zcta_county = census("tab20_zcta520_county20_natl.txt", "COUNTY")
zcta_place = census("tab20_zcta520_place20_natl.txt", "PLACE")

safmr = defaultdict(list)
for r in rows("FY27_safmrs.xlsx")[1:]:
    zip_code = str(r[0]).zfill(5)
    safmr[zip_code].append({"area": r[1], "rents": [r[3], r[6], r[9], r[12], r[15]]})

# For ZIPs with no ZCTA (post office boxes), the state most ZCTAs with the same first three digits are in.
prefix_states = defaultdict(lambda: defaultdict(int))
for z, (county, _) in zcta_county.items():
    if county[:2] in state_fips:
        prefix_states[z[:3]][state_fips[county[:2]]] += 1

# ---------- Price areas and sales tax ----------

areas, county_area, us_rpp = price_areas(state_fips)
ct_area = ct_zcta_areas(county_area)
localtax = load_localtax()
pop = zcta_population()


def hud_area(code):
    """The metro area a HUD FMR area code names ("METRO35620M35620"), or None."""
    if code.startswith("METRO") and code[5:10] in areas:
        return code[5:10]
    return None


zips = {}
counts = defaultdict(int)
for z in sorted(set(safmr) | set(zcta_county)):
    county = zcta_county.get(z, (None, None))[0]
    cf = county_fmr.get(county) if county else None
    options = safmr.get(z, [])
    chosen = None
    if options:
        chosen = next((o for o in options if cf and o["area"] == cf["area"]), options[0])

    if cf:
        state = cf["state"]
    elif chosen and len(area_states.get(chosen["area"], ())) == 1:
        state = next(iter(area_states[chosen["area"]]))
    elif chosen and chosen["area"].startswith("NCNTY") and chosen["area"][5:7] in state_fips:
        state = state_fips[chosen["area"][5:7]]
    elif prefix_states.get(z[:3]):
        state = max(prefix_states[z[:3]].items(), key=lambda kv: kv[1])[0]
    else:
        continue
    if state not in STATES:
        continue

    if chosen:
        rents, source = chosen["rents"], 0
        metro = chosen["area"].startswith("METRO")
    elif cf:
        rents, source = cf["rents"], 1
        metro = cf["metro"]
    else:
        continue

    if z in zcta_place:
        name = place_name(zcta_place[z][1])
    elif cf:
        name = cf["name"]
    elif chosen and chosen["area"] in area_names:
        name = re.sub(r",.*$", "", area_names[chosen["area"]]) + " area"
    else:
        name = NAMES[state]
    if county and county.startswith("09") and z in ct_area:
        area = ct_area[z]
    elif county:
        area = area_of(county, county_area, state_fips)
    else:
        area = (hud_area(chosen["area"]) if chosen else None) or f"NM-{state}"
    if area not in areas:  # BEA has no nonmetro price level for this state (Delaware's Sussex County)
        area = nonmetro_area(state, areas)
    zips[z] = [state, name, 1 if metro else 0, *[int(x) for x in rents], source, area]
    counts["safmr" if source == 0 else "county"] += 1

sales = {z: tuple(v) for z, v in localtax["sales"].items()}
zcta_state = {z: row[0] for z, row in zips.items() if z in sales}
zcta_area = {z: row[9] for z, row in zips.items() if z in sales}
national_sales, state_sales, area_sales = sales_averages(sales, zcta_state, zcta_area, pop)

# ZIPs with no ZCTA (post office boxes) take the sales rate and local taxes every ZCTA with the same
# first three digits in the same state shares. Where those ZCTAs differ, the sales rate is the average
# of the price area's part of the state (a metro can span states with very different rates), else the
# state's, and there are no local income taxes.
prefix_sales, prefix_local, area_state = defaultdict(set), defaultdict(set), defaultdict(list)
for z, st in zcta_state.items():
    prefix_sales[(z[:3], st)].add(sales[z])
    prefix_local[(z[:3], st)].add(tuple(localtax["local"].get(z, [])))
    area_state[(zcta_area[z], st)].append((pop.get(z, 0), *sales[z]))
area_state_sales = {k: weighted_rates(v) for k, v in area_state.items()}
for z, row in zips.items():
    key = (z[:3], row[0])
    if z in sales:
        g, f = sales[z]
        local = localtax["local"].get(z, [])
        counts["salesFromZcta"] += 1
    else:
        if len(prefix_sales[key]) == 1:
            g, f = next(iter(prefix_sales[key]))
            counts["salesFromPrefix"] += 1
        else:
            avg = area_state_sales.get((row[9], row[0]))
            counts["salesAreaAverage" if avg else "salesStateAverage"] += 1
            avg = avg or state_sales[row[0]]
            g, f = avg["general"], avg["grocery"]
        local = list(next(iter(prefix_local[key]))) if len(prefix_local[key]) == 1 else []
        counts["localFromPrefix"] += 1 if local else 0
    row += [g, f, local, pop.get(z, 0)]
missing_sales = sorted(set(sales) - set(zips))

# ---------- Property tax ----------

ptax = property_tax(zcta_county, state_fips)


def weighted_median(rows):
    """The middle row by weight, from (weight, rate, value, capped) rows ordered by value."""
    rows = sorted(rows, key=lambda r: (r[3], r[2]))  # a top-coded home is worth more than any value shown
    half, seen = sum(r[0] for r in rows) / 2, 0
    for r in rows:
        seen += r[0]
        if seen >= half:
            return r
    return rows[-1]


# ZIPs with no ZCTA (post office boxes) take the owner-weighted rate and median home value of the
# ZCTAs with the same first three digits in their state, or the state's.
prefix_property = defaultdict(list)
for z, (rate, value, _, capped) in ptax["zcta"].items():
    if z in zips:
        owners = ptax["detail"][z]["owners"] or 0
        prefix_property[(z[:3], zips[z][0])].append((owners, rate, value, capped))
for z, row in zips.items():
    if z in ptax["zcta"]:
        row += list(ptax["zcta"][z])
        counts["propertyFromZcta"] += 1
        continue
    group = [g for g in prefix_property.get((z[:3], row[0]), []) if g[0] > 0]
    if group:
        rate = round(sum(g[0] * g[1] for g in group) / sum(g[0] for g in group), 3)
        _, _, value, capped = weighted_median(group)  # capped when the middle home is a top-coded ZCTA's
        row += [rate, value, AREA, capped]
        counts["propertyFromPrefix"] += 1
    else:
        row += [ptax["states"][row[0]]["rate"], ptax["states"][row[0]]["homeValue"], STATE, 0]
        counts["propertyFromState"] += 1

# ---------- Urban share ----------

# ZIPs with no ZCTA take the population-weighted share of the ZCTAs with the same first three digits in
# their state, and the size class most of those people live in; with none, 0% urban.
urban = urban_shares(pop)
prefix_urban = defaultdict(list)
for z, row in zips.items():
    if z in sales:
        pct, size = urban.get(z, (0, 0))
        prefix_urban[(z[:3], row[0])].append((pop.get(z, 0), pct, size))
for z, row in zips.items():
    if z in sales:
        row += list(urban.get(z, (0, 0)))
        continue
    group = [g for g in prefix_urban.get((z[:3], row[0]), []) if g[0] > 0]
    if group:
        people = sum(g[0] for g in group)
        sizes = defaultdict(int)
        for g in group:
            sizes[g[2]] += g[0] * g[1]
        row += [round(sum(g[0] * g[1] for g in group) / people), max(sizes, key=sizes.get) if any(sizes.values()) else 0]
    else:
        row += [0, 0]
urban_pop = sum(pop.get(z, 0) * urban.get(z, (0, 0))[0] / 100 for z in sales)
print(f"  urban: {urban_pop / sum(pop.get(z, 0) for z in sales):.1%} of ZCTA population in an urban area")

manual_ptax = manual["propertyTax"]
col_out["propertyTax"] = {
    "cites": sorted({"census-acs-5y-property", "census-acs-1y-property"} | set(manual_ptax["cites"])),
    "confidence": "primary",
    "section": "ACS 2020-2024 5-year B25090 / B25082 (rates), 2025 1-year B25077, B25103, B25003 (values, taxes, owner share)",
    "rateYears": "2020-2024",
    "valueYear": 2025,
    "national": {
        "ratePct": ptax["national"]["rate"],
        "homeValue": ptax["national"]["homeValue"],
        "medianTax": ptax["national"]["medianTax"],
        "ownerShare": ptax["national"]["ownerShare"],
    },
    "states": {
        st: {
            "ratePct": ptax["states"][st]["rate"],
            "homeValue": ptax["states"][st]["homeValue"],
            "medianTax": ptax["states"][st]["medianTax"],
            "ownerShare": ptax["states"][st]["ownerShare"],
        }
        for st in sorted(STATES)
    },
    "resetOnSale": manual_ptax["resetOnSale"],
    "notes": manual_ptax["notes"],
    "note": (
        "ratePct is the effective property tax rate owners report paying: aggregate real estate taxes over "
        "aggregate home value, ACS 2020-2024. Checked against official 2025 effective rates in New Jersey and "
        "Wisconsin it ran about 4% low at the median (0.96 in both); the 2025 1-year rate runs lower because owners' value "
        "estimates rose faster than bills. homeValue is the 2025 median value of owner-occupied homes. Rates "
        "for each ZIP are in the ZIP table; the method is in dataset/col/property.py. " + manual_ptax["note"]
    ),
}
col_out["sources"].update(
    {
        "census-acs-5y-property": {
            "name": "Census ACS 2020-2024 5-year summary file, tables B25003, B25032, B25077, B25082, B25090, B25103",
            "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/",
        },
        "census-acs-1y-property": {
            "name": "Census ACS 2025 1-year summary file, tables B25003, B25077, B25103",
            "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2025/table-based-SF/data/1YRData/",
        },
    }
)

col_out["sources"].update(
    {
        "bea-marpp": {"name": "BEA Regional Price Parities by metropolitan area, 2024 (MARPP)", "url": "https://apps.bea.gov/regional/zip/MARPP.zip"},
        "bea-parpp": {"name": "BEA Regional Price Parities by state metropolitan and nonmetropolitan portion, 2024 (PARPP)", "url": "https://apps.bea.gov/regional/zip/PARPP.zip"},
        "omb-cbsa-2023": {"name": "OMB Bulletin 23-01 delineation file (Census list1_2023.xlsx)", "url": "https://www2.census.gov/programs-surveys/metro-micro/geographies/reference-files/2023/delineation-files/list1_2023.xlsx"},
        "census-acs-pop": {"name": "Census ACS 2020-2024 5-year, table B01003 total population (ZCTAs)", "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat"},
        "census-zcta-cousub": {"name": "Census 2020 ZCTA to county subdivision relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_cousub20_natl.txt"},
        **localtax["sources"],
    }
)
col_out["prices"] = {
    "cites": ["bea-marpp", "bea-parpp", "omb-cbsa-2023"],
    "confidence": "primary",
    "section": "MARPP and PARPP line codes 1-5, 2024",
    "year": 2024,
    "unitedStates": us_rpp,
    "areas": dict(sorted(areas.items())),
    "note": (
        "Price levels by metropolitan area, and for the part of each state outside metro areas (which includes "
        "micropolitan counties), with the United States at 100. A ZIP takes the area of its main county under "
        "OMB's 2023 delineation. A Connecticut ZIP takes the planning region of the town holding most of its land. "
        "BEA has no figure for nonmetro Delaware, so Sussex County takes Delaware's metro part (MP-DE)."
    ),
}
col_out["salesTax"] = {
    "cites": sorted(set(localtax["sources"]) | {"census-acs-pop", "census-zcta-cousub"}),
    "confidence": "primary",
    "effective": localtax["effective"],
    "national": national_sales,
    "states": state_sales,
    "areas": area_sales,
    "note": (
        "Combined state and local sales tax percents, on general goods and on groceries, averaged over each "
        "state, price area and the nation by ZIP population. Rates by ZIP are in the ZIP table; how each "
        "state's were built is in dataset/col/README.md."
    ),
}

zips_out = {
    "schemaVersion": 5,
    "fiscalYear": 2027,
    "sources": {
        "census-acs-5y-property": col_out["sources"]["census-acs-5y-property"],
        "hud-safmr": {"name": "HUD FY2027 Small Area Fair Market Rents by ZIP code", "url": "https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_safmrs.xlsx"},
        "hud-fmr": sources["hud-fmr"],
        "census-zcta-county": {"name": "Census 2020 ZCTA to county relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt"},
        "census-zcta-place": {"name": "Census 2020 ZCTA to place relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_place20_natl.txt"},
        "census-ua-zcta": sources["census-ua-zcta"],
        "census-ua-list": sources["census-ua-list"],
    },
    "columns": [
        "state", "name", "metro", "rent0", "rent1", "rent2", "rent3", "rent4", "rentSource",
        "priceArea", "salesGeneral", "salesGrocery", "localTaxes", "population",
        "propertyTaxRate", "homeValue", "propertySource", "homeValueCapped", "urbanPct", "urbanSize",
    ],
    "note": (
        "rentSource 0 is HUD's Small Area FMR for the ZIP, 1 is the county FMR where HUD lists no Small Area FMR. "
        "A ZIP in several HUD areas takes the one its main county is in. The main county and place are the ones "
        "sharing the most land with the ZIP's ZCTA. ZIPs with no ZCTA take their state from the HUD area, or from "
        "the first three digits. priceArea is a key of col.json prices.areas. salesGeneral and salesGrocery "
        "are combined state and local sales tax percents in effect 2026-10-01 (dataset/col/localtax). "
        "localTaxes are keys of the tax bundle's localTaxes. population is the ZCTA's ACS 2020-2024 estimate "
        "(0 for ZIPs with no ZCTA). A ZIP with no ZCTA takes the sales tax and local taxes that every ZCTA with "
        "the same first three digits in its state shares. Where they differ, it gets its price area's "
        "population-weighted average sales tax within its state (else its state's) and no local income tax. "
        "propertyTaxRate is the effective property tax rate in percent (ACS 2020-2024, dataset/col/property.py), "
        "homeValue the 2025 median value of owner-occupied homes in dollars. propertySource says how much of the "
        "rate is the ZIP's own: 0 mostly its own, 1 a blend with its county, 2 mostly its county, 3 the "
        "owner-weighted average of ZCTAs sharing its first three digits in its state (ZIPs with no ZCTA), 4 the "
        "state's. homeValueCapped is 1 where Census reports the median only as $2,000,000 or more. "
        "urbanPct is the percent of the ZCTA's people in a 2020 Census urban area (each area's people spread "
        "over its land), urbanSize the size class 0-5 of its main urban area (col.json transport.urban). ZIPs "
        "with no ZCTA take the population-weighted figures of ZCTAs sharing their first three digits in their state."
    ),
    "zips": zips,
}

OUT.mkdir(exist_ok=True)
(OUT / "col.json").write_text(json.dumps(col_out, indent=1) + "\n")
(OUT / "zips.json").write_text(json.dumps(zips_out, separators=(",", ":")) + "\n")
print(f"col.json: {len(col_out['states'])} states, childcare missing for {missing}")
print(f"zips.json: {len(zips)} ZIP codes ({counts['safmr']} Small Area FMR, {counts['county']} county FMR)")
print(f"  sales tax: {counts['salesFromZcta']} from their ZCTA, {counts['salesFromPrefix']} from their 3-digit prefix, "
      f"{counts['salesAreaAverage']} price area average, {counts['salesStateAverage']} state average; "
      f"{counts['localFromPrefix']} ZIPs with no ZCTA got local taxes from their prefix; "
      f"{len(missing_sales)} ZCTAs with a rate but no ZIP row; national average {national_sales}")
print(f"  property tax: {counts['propertyFromZcta']} from their ZCTA, {counts['propertyFromPrefix']} from their "
      f"3-digit prefix, {counts['propertyFromState']} state; ZCTA sources {ptax['counts']}")
