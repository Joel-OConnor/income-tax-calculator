"""Georgia: the DOR rate chart effective 2026-10-01 gives a combined rate for each county
(codes 001-159, in DOR's alphabetical order, which is not FIPS order) and a few city splits:
Atlanta in Fulton (060A) and DeKalb (044A), Hapeville, College Park and East Point in Fulton
(800-802), and College Park in Clayton (804). Codes 803 and 805 are two downtown Atlanta
redevelopment zones with almost no residents, so they're left out.

A ZCTA takes its main county's row, or the city row when Atlanta, Hapeville, College Park or
East Point covers most of it. Unincorporated areas and other cities use the county row.

Groceries: food is exempt from the 4% state tax but, per DOR's miscellaneous rate chart, pays all
applicable local taxes, so the grocery rate is the combined rate minus 4. The one exception the
chart lists is DeKalb outside Atlanta (044F), where food pays 3% (no SPLOST on food). No local
income taxes.
"""

import re

from ctx import TAX, norm, pdf_text

STATE = "GA"

SOURCES = {
    "ga-dor-rates-2026q4": {
        "name": "Georgia DOR, sales and use tax rate chart effective October 1, 2026",
        "url": "https://dor.georgia.gov/document/document/httpsdorgeorgiagovdocumentdocumentgeneral-rate-chart-effective-october-1-2026/download",
    },
    "ga-dor-misc-2026q4": {
        "name": "Georgia DOR, sales exempt from certain local taxes (miscellaneous rate chart), October 1, 2026",
        "url": "https://dor.georgia.gov/document/document/effective-october-1-2026-december-31-2026-miscellaneous-rate-chart-only/download",
    },
}

NOTES = [
    "Rates are set by county, 6% to 9%, with Atlanta at 8.9% and Hapeville, College Park and East Point at 8.75% to 9%.",
    "Groceries are exempt from the 4% state tax but pay the local taxes, so 2% to 5%; DeKalb outside Atlanta charges 3%.",
    "Many counties are adding a new property-tax-relief sales tax (FLOST), so rates change from quarter to quarter.",
]

STATE_RATE = 4.0
ATLANTA, HAPEVILLE, COLLEGE_PARK, EAST_POINT = "1304000", "1336472", "1317776", "1325720"
FULTON, DEKALB, CLAYTON = "13121", "13089", "13063"
DEKALB_FOOD = 3.0  # 044F "DeKalb (Not Atlanta) Exempt Food 3 Exempt from 4% State, SPLOST" on the Oct 1, 2026 misc chart, which also says "In all other jurisdictions, exempt food is subject to all applicable local taxes."

# (place GEOID, main county FIPS) -> chart code
CITY_ROWS = {
    (ATLANTA, FULTON): "060A",
    (ATLANTA, DEKALB): "044A",
    (HAPEVILLE, FULTON): "800",
    (COLLEGE_PARK, FULTON): "801",
    (EAST_POINT, FULTON): "802",
    (COLLEGE_PARK, CLAYTON): "804",
}


def chart() -> dict[str, tuple[str, float]]:
    """{code: (jurisdiction name, combined rate %)} from the three-column chart."""
    text = pdf_text(TAX / "GA_general_rate_chart_2026-10.pdf")
    pat = re.compile(r"(?:^|\s)(\d{3}[A-Z]?)\s+([A-Za-z][A-Za-z.()* ]*?)\s+(\d+(?:\.\d+)?)(?=\s)")
    out = {}
    for line in text.splitlines():
        for m in pat.finditer(line):
            out[m.group(1)] = (m.group(2).strip(), float(m.group(3)))
    if len(out) != 167:
        raise ValueError(f"GA: parsed {len(out)} chart rows, want 167")
    return out


def county_codes(ctx, rows) -> dict[str, str]:
    """{county FIPS: chart code} for codes 001-159, matched by name."""
    by_name = ctx.county_by_name(STATE)
    out, missed = {}, []
    for code, (name, _) in rows.items():
        if not re.fullmatch(r"\d{3}", code) or int(code) > 159:
            continue
        base = re.sub(r"\(.*\)|\*", "", name).strip()
        g = by_name.get(norm(base))
        if g is None:
            missed.append((code, name))
        else:
            out[g] = code
    if missed or len(out) != 159:
        raise ValueError(f"GA: {len(out)} counties matched; unmatched {missed}")
    return out


def sales(ctx):
    rows = chart()
    codes = county_codes(ctx, rows)
    places = ctx.place_names(STATE)
    for g, _ in CITY_ROWS:
        if g not in places:
            raise ValueError(f"GA: {g} is not an incorporated place")
    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        p = ctx.place(z)
        code = CITY_ROWS.get((p.geoid if p else None, c), codes[c])
        rate = rows[code][1]
        food = DEKALB_FOOD if code == "044" else rate - STATE_RATE
        out[z] = (rate, food)
    return out
