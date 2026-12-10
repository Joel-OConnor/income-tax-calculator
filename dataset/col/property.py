"""
Property tax rates and home values for build_col.py.

Rate: the effective property tax rate of a place is the aggregate real estate taxes its owners
pay divided by the aggregate value of their homes, from the American Community Survey: table B25090
(aggregate real estate taxes paid) over table B25082 (aggregate value). Both have the universe
"Owner-occupied housing units", so the two aggregates cover the same homes. The 2024 subject
definitions say the tax question (Housing Question 20) covers all real estate taxes on the whole
property (land and buildings) payable to every taxing jurisdiction, special assessments included,
converted to a yearly amount, while value (Housing Question 19) is the owner's own estimate of what
the house and lot would sell for. So the rate is what existing owners report paying on what they
think the home is worth. Rebates paid apart from the bill (New Jersey's ANCHOR, New York's STAR
credit, Minnesota's refund) are not taken off, since owners report the bill.

Which years: the rates are the 2020-2024 5-year figures, not brought forward to 2025. The 2025
1-year rate runs lower in most states because owners' value estimates rose faster than their tax
bills, but checked against official 2025 effective rates (New Jersey's by municipality, Wisconsin's
by county) the 2020-2024 figure came within about 5% at the median, and the 2025 one ran 15 to 20%
low. Official rates divide by assessed values that trail the market, which the Census figure does
not. Home values are brought to 2025 by each state's ratio of its 2025 1-year median value to its
2020-2024 median, so rate times value is a 2025 tax bill.

Places: every ZCTA's rate is a blend of its own and its main county's, weighted by how precise its
own is. The relative error of the ratio comes from the two 90% margins of error (standard error =
margin / 1.645): cv^2 = cv_tax^2 + cv_value^2. That is an upper bound, since the two aggregates rise
and fall together; the observed spread of ZCTA rates around their county's runs about 0.7 of it, so
the weight on the ZCTA is w = 0.01 / (0.01 + (0.7 cv)^2). A ZCTA with a 14% error gets half the
weight, one with 5% gets 89%. The blend is taken on logarithms, so a ZCTA at half its county's rate
and full weight-sharing lands at 71% of the county, not 75%. There is no cutoff by size, so
neighboring ZIPs on either side of a size line do not jump. The county takes over entirely where the
ZCTA has no usable rate (missing, zero or a Census jam value) and where mobile homes are more than a
quarter of owner-occupied homes (B25032 E011 over E002). Many states tax mobile homes as personal
property, so owners report little real estate tax on them and the ZCTA's figure would understate the
tax on a house.

Counties: the county's aggregate rate. Connecticut's ZCTAs point at the eight old counties in the
2020 relationship file while the ACS now reports planning regions, so a county the ACS does not list
is rebuilt by adding up the aggregates of the ZCTAs whose main county it is. A county with neither
(some Alaska census areas) takes its median tax over its median value (B25103 / B25077). Where none
of that exists the state's rate stands in.

Home value: the ZCTA's median owner-occupied home value (B25077), or its county's, or its state's,
times the state's 2025 ratio. Census codes a median of $2,000,000 or more as 2000001 and one under
$10,000 as 9999. A top-coded median is kept at $2,000,000, not scaled, and flagged so the app can say
"$2 million or more"; a bottom-coded one falls back to the county.

States and the nation: the 2020-2024 aggregate rate, so a state's figure is on the same footing as
its ZIPs', with the 2025 1-year median value, median taxes paid (B25103) and owner share (B25003).

Files: raw/taxes/property/acsdt5y2024-b25003, b25032, b25077, b25082, b25090, b25103 and
acsdt1y2025-b25003, b25077, b25103 (.dat), from the ACS table-based summary files on
www2.census.gov (dataset/taxes/fetch.sh downloads them). Puerto Rico and anything else not in
state_fips is skipped.
"""

import math
from collections import defaultdict
from pathlib import Path

HERE = Path(__file__).parent
PROPERTY = HERE / "raw" / "taxes" / "property"

PRIOR = 0.01  # spread of true ZCTA rates around their county's, as a variance of the log
NOISE = 0.7  # observed noise over the margin-of-error bound (check_zcta_vs_county_dispersion.csv)
MOBILE_LIMIT = 0.25  # owner-occupied mobile homes' share above which the county is used
Z90 = 1.645  # ACS margins of error are 90% intervals

TOP_VALUE, BOTTOM_VALUE = 2000001, 9999  # B25077 codes for "$2,000,000 or more" and "less than $10,000"
TOP_VALUE_FLOOR = 2_000_000

# Display buckets for how much of a ZIP's rate is its own.
OWN, BLEND, COUNTY, AREA, STATE = 0, 1, 2, 3, 4
OWN_W, COUNTY_W = 0.8, 0.2

LEVELS = {"860Z200US": "zcta", "0500000US": "county", "0400000US": "state", "0100000US": "nation"}
PREFIXES = tuple(LEVELS)
CONTROLLED = -555555555  # a margin on a controlled estimate: no sampling error, so 0


def _number(text):
    """An estimate or margin as an int, or None when it is empty or a Census jam value (all negative).

    The one exception is the margin code for a controlled estimate, which means zero error.
    """
    try:
        n = int(text)
    except ValueError:
        try:
            n = int(float(text))
        except ValueError:
            return None
    if n == CONTROLLED:
        return 0
    return n if n >= 0 else None


def read_table(name):
    """{level: {geoid: (raw text fields after GEO_ID)}} for ZCTAs, counties, states and the nation.

    ZCTA and county keys are 5 digits, state keys 2, the nation "US".
    """
    out = {level: {} for level in LEVELS.values()}
    with open(PROPERTY / f"{name}.dat") as f:
        next(f)
        for line in f:
            if not line.startswith(PREFIXES):
                continue
            p = line.rstrip("\n").split("|")
            out[LEVELS[p[0][:9]]][p[0][9:] or "US"] = p[1:]
    return out


def column(table, level, estimate):
    """{geoid: int or None} for estimate number `estimate` (1 = E001); add 1000 for its margin."""
    i = (estimate % 1000 - 1) * 2 + (1 if estimate >= 1000 else 0)
    return {k: _number(v[i]) if i < len(v) else None for k, v in table[level].items()}


def ratio_cv(tax, tax_moe, value, value_moe):
    """Relative standard error of tax / value, upper bound; None when a margin is not usable."""
    if not tax or not value or tax_moe is None or value_moe is None:
        return None
    return math.hypot(tax_moe / Z90 / tax, value_moe / Z90 / value)


def rate_pct(tax, value):
    """Aggregate tax over aggregate value as a percent, or None when either is missing or zero."""
    if not tax or not value:
        return None
    return 100 * tax / value


def weight(cv):
    """The ZCTA's share of a blend with its county: 0 without a usable margin."""
    if cv is None:
        return 0.0
    return PRIOR / (PRIOR + (NOISE * cv) ** 2)


def blend(own, other, w):
    """Weighted geometric mean of two positive rates."""
    if w <= 0:
        return other
    if w >= 1:
        return own
    return math.exp(w * math.log(own) + (1 - w) * math.log(other))


def usable_median(m):
    """A median value that is neither missing nor a top or bottom code."""
    return m if m and m not in (TOP_VALUE, BOTTOM_VALUE) else None


def load(vintage, tables):
    """{level: {geoid: {field: int or None}}} for one release, from {field: (table, estimate)}."""
    read = {t: read_table(f"acsdt{vintage}-{t}") for t, _ in tables.values()}
    out = {}
    for level in LEVELS.values():
        fields = {name: column(read[t], level, e) for name, (t, e) in tables.items()}
        keys = set().union(*fields.values())
        out[level] = {k: {name: f.get(k) for name, f in fields.items()} for k in keys}
    return out


FIVE_YEAR = {
    "tax": ("b25090", 1), "taxMoe": ("b25090", 1001),
    "value": ("b25082", 1), "valueMoe": ("b25082", 1001),
    "occupied": ("b25003", 1), "owners": ("b25003", 2),
    "median": ("b25077", 1), "medianTax": ("b25103", 1),
    "ownerUnits": ("b25032", 2), "ownerMobile": ("b25032", 11),
}
ONE_YEAR = {
    "occupied": ("b25003", 1), "owners": ("b25003", 2),
    "median": ("b25077", 1), "medianTax": ("b25103", 1),
}


def county_rates(five, zcta_county, state_fips):
    """{county: (rate_pct, how)}, how being "acs", "zctas" (summed from its ZCTAs) or "medians"."""
    out = {}
    for c, row in five["county"].items():
        if c[:2] not in state_fips:
            continue
        r = rate_pct(row["tax"], row["value"])
        if r is not None:
            out[c] = (r, "acs")
    sums = defaultdict(lambda: [0, 0])
    for z, (c, _) in zcta_county.items():
        if c in out or c[:2] not in state_fips:
            continue
        row = five["zcta"].get(z)
        if row and row["tax"] and row["value"]:
            sums[c][0] += row["tax"]
            sums[c][1] += row["value"]
    for c, (t, v) in sums.items():
        out[c] = (rate_pct(t, v), "zctas")
    for c, row in five["county"].items():
        if c in out or c[:2] not in state_fips:
            continue
        m = usable_median(row["median"])
        if m and row["medianTax"] is not None:
            out[c] = (100 * row["medianTax"] / m, "medians")
    return out


def summary(five, one):
    """A state's or the nation's figures: the 2020-2024 rate with 2025 value, tax and owner share."""
    rate = rate_pct(five["tax"], five["value"])
    return {
        "rate": round(rate, 3),
        "homeValue": one["median"],
        "medianTax": one["medianTax"],
        "ownerShare": round(100 * one["owners"] / one["occupied"], 1),
    }


def property_tax(zcta_county, state_fips):
    """zcta_county: {zcta: (county_fips5, label)} as build_col.py's census(...) returns. state_fips: {'06': 'CA', ...}.

    Returns {"zcta", "states", "national", "valueRatio", "counts", "detail"}:
      zcta: {zcta: (rate_pct, home_value, source, capped)}; rate_pct to 3 decimals, home_value in
        2025 dollars to the nearest $100, source OWN (w >= 0.8), BLEND, COUNTY (w < 0.2) or STATE (no
        county rate, so mostly the state's), capped 1 when the median is Census's "$2,000,000 or more"
      states: {ST: {rate, homeValue, medianTax, ownerShare}}; national: the same for the country
      valueRatio: {ST: 2025 median value over 2020-2024}
      counts: how many ZCTAs took each source and why, plus data checks
      detail: {zcta: every intermediate}, for checking
    """
    five, one = load("5y2024", FIVE_YEAR), load("1y2025", ONE_YEAR)
    counties = county_rates(five, zcta_county, state_fips)
    state_rate = {st: rate_pct(five["state"][f]["tax"], five["state"][f]["value"]) for f, st in state_fips.items()}
    state_median = {st: usable_median(five["state"][f]["median"]) for f, st in state_fips.items()}
    value_ratio = {}
    for f, st in state_fips.items():
        v5, v1 = usable_median(five["state"][f]["median"]), usable_median(one["state"][f]["median"])
        value_ratio[st] = v1 / v5

    counts = defaultdict(int)
    zcta, detail = {}, {}
    for z, (county, _) in sorted(zcta_county.items()):
        st = state_fips.get(county[:2])
        if st is None:
            counts["skipped: not in a state (Puerto Rico)"] += 1
            continue
        row = five["zcta"].get(z) or {}
        zrate = rate_pct(row.get("tax"), row.get("value"))
        cv = ratio_cv(row.get("tax"), row.get("taxMoe"), row.get("value"), row.get("valueMoe"))
        units = row.get("ownerUnits") or 0
        mobile = (row.get("ownerMobile") or 0) / units if units else None

        if county in counties:
            target, how = counties[county]
            counts[f"county rate from {how}"] += 1
        else:
            target, how = state_rate[st], "state"
            counts["county rate missing, state used"] += 1

        if zrate is None:
            w, reason = 0.0, "no ZCTA rate"
        elif mobile is not None and mobile > MOBILE_LIMIT:
            w, reason = 0.0, "mobile homes"
        else:
            w, reason = weight(cv), "blend"
        rate5 = blend(zrate, target, w) if zrate else target
        if how == "state" and w < COUNTY_W:
            source = STATE
        else:
            source = OWN if w >= OWN_W else BLEND if w >= COUNTY_W else COUNTY
        counts[f"source {source}"] += 1
        counts[f"reason: {reason}"] += 1

        raw_median = row.get("median")
        capped = 0
        if raw_median == TOP_VALUE:
            value, vsource, capped = TOP_VALUE_FLOOR, "top-coded", 1
        else:
            if usable_median(raw_median):
                value5, vsource = raw_median, "zcta"
            elif usable_median(five["county"].get(county, {}).get("median")):
                value5, vsource = five["county"][county]["median"], "county"
            else:
                value5, vsource = state_median[st], "state"
            value = int(round(value5 * value_ratio[st], -2))
        counts[f"value: {vsource}"] += 1

        rate = round(rate5, 3)
        zcta[z] = (rate, value, source, capped)
        detail[z] = {
            "state": st, "county": county, "owners": row.get("owners"), "zctaRate": zrate, "cv": cv,
            "w": w, "target": target, "targetFrom": how, "mobileShare": mobile, "reason": reason,
            "source": source, "rate": rate, "median5": raw_median, "valueSource": vsource, "value": value,
        }

    states = {st: summary(five["state"][f], one["state"][f]) for f, st in state_fips.items()}
    return {
        "zcta": zcta,
        "states": states,
        "national": summary(five["nation"]["US"], one["nation"]["US"]),
        "valueRatio": {st: round(r, 4) for st, r in value_ratio.items()},
        "counts": dict(sorted(counts.items())),
        "detail": detail,
    }
