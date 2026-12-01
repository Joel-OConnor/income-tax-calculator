"""Builds the cost-of-living data from the official files in raw/ and the
hand-curated figures in manual.json. Writes generated/col.json (state and
national figures, sent to the browser) and generated/zips.json (rent and
place name by ZIP code, looked up on the server).

    python build_col.py

Needs openpyxl. The raw files are listed in README.md with where to get them.
`npm run build:data` then validates the output and copies it into dist/.
"""

import json
import math
import re
import statistics
from collections import defaultdict
from pathlib import Path

import openpyxl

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


raw_by_size = {key: [total(size, parts, c) for c in SIZE_COLUMNS] for key, parts in SPENDING.items()}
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
        quint = total(quintile, parts, q) / math.sqrt(quintile_people[q])
        avg = total(quintile, parts, 0) / math.sqrt(quintile_people[0])
        level_ratio[level][key] = round(quint / avg, 4)

spending = {
    "cites": ["bls-ce-size", "bls-ce-quintile", "bls-ce-detail"],
    "confidence": "primary",
    "section": "Table 1400 (size of consumer unit), Table 1101 (quintiles of income), Table 2500 (all consumer units, detail)",
    "year": 2025,
    "people": [size_people[c] for c in SIZE_COLUMNS],
    "bySize": by_size,
    "internet": monthly(internet, CE_FACTOR),
    "levelRatio": level_ratio,
    "note": (
        f"Monthly, in {PRICE_MONTH} dollars: 2025 annual means times {CE_FACTOR:.5f} (CPI-U) over 12. "
        f"Household sizes are one to five or more people. Where a bigger household spent less, "
        f"neighboring sizes are averaged (weighted by households) so the figure never falls as the "
        f"household grows: {', '.join(smoothed)}. Internet is the all-households mean, "
        f"taken out of other household expenses at its share of that item ({internet_share:.4f}). "
        f"Level ratios compare the second, third and fourth income quintiles to all households, "
        f"each divided by the square root of its average household size."
    ),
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
        "hud-fmr-notice": {"name": "Fair Market Rents for FY2027, 91 FR 56156 (September 1, 2026)", "url": "https://www.govinfo.gov/content/pkg/FR-2026-09-01/pdf/2026-17891.pdf"},
        "dol-ndcp": {"name": "DOL Women's Bureau, National Database of Childcare Prices, state-level estimates 2008-2022", "url": "https://www.dol.gov/sites/dolgov/files/WB/NDCP2022-state-level-estimates-and-rankings.xlsx"},
        "dol-ndcp-report": {"name": "National Database of Childcare Prices Technical Report (September 2024)", "url": "https://www.dol.gov/sites/dolgov/files/WB/National-Database-of-Childcare-Prices-Technical-Report.pdf"},
    }
)
food = dict(manual["food"])
ref = food["referenceFamily"]
food["stateFactor"] = {st: round(ref[st] / ref["mainland"], 4) for st in ("AK", "HI")}

col_out = {
    "schemaVersion": 2,
    "priceMonth": PRICE_MONTH,
    "sources": sources,
    "states": {st: NAMES[st] for st in sorted(STATES)},
    "rent": rent,
    "food": food,
    "spending": spending,
    "childcare": childcare,
    "rpp": manual["rpp"],
    "autoInsurance": manual["autoInsurance"],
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
    zips[z] = [state, name, 1 if metro else 0, *[int(x) for x in rents], source]
    counts["safmr" if source == 0 else "county"] += 1

zips_out = {
    "schemaVersion": 2,
    "fiscalYear": 2027,
    "sources": {
        "hud-safmr": {"name": "HUD FY2027 Small Area Fair Market Rents by ZIP code", "url": "https://www.huduser.gov/portal/datasets/fmr/fmr2027/FY27_safmrs.xlsx"},
        "hud-fmr": sources["hud-fmr"],
        "census-zcta-county": {"name": "Census 2020 ZCTA to county relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_county20_natl.txt"},
        "census-zcta-place": {"name": "Census 2020 ZCTA to place relationship file", "url": "https://www2.census.gov/geo/docs/maps-data/data/rel2020/zcta520/tab20_zcta520_place20_natl.txt"},
    },
    "columns": ["state", "name", "metro", "rent0", "rent1", "rent2", "rent3", "rent4", "rentSource"],
    "note": (
        "rentSource 0 is HUD's Small Area FMR for the ZIP, 1 is the county FMR where HUD lists no Small Area FMR. "
        "A ZIP in several HUD areas takes the one its main county is in. The main county and place are the ones "
        "sharing the most land with the ZIP's ZCTA. ZIPs with no ZCTA take their state from the HUD area, or from "
        "the first three digits."
    ),
    "zips": zips,
}

OUT.mkdir(exist_ok=True)
(OUT / "col.json").write_text(json.dumps(col_out, indent=1) + "\n")
(OUT / "zips.json").write_text(json.dumps(zips_out, separators=(",", ":")) + "\n")
print(f"col.json: {len(col_out['states'])} states, childcare missing for {missing}")
print(f"zips.json: {len(zips)} ZIP codes ({counts['safmr']} Small Area FMR, {counts['county']} county FMR)")
