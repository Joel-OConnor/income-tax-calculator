"""Florida: 6% state sales tax plus each county's discretionary sales surtax for calendar 2026.
There are no city sales taxes, so a ZCTA takes its main county's rate. Food for home consumption
is exempt from the state tax, and the surtax only applies to sales the state taxes, so groceries
are 0% everywhere. No local income taxes.

The county surtax comes from the EDR 2026 workbook (county-government "Current Tax Rate" plus the
school district "Current Tax Rate") and is checked against DOR's DR-15DSS for 2026.
"""

import re

from ctx import TAX, norm, pdf_text, xlsx_rows

STATE = "FL"

SOURCES = {
    "fl-edr-ldss-2026": {
        "name": "Florida EDR, 2026 local discretionary sales surtax rates in Florida's counties (xlsx)",
        "url": "https://edr.state.fl.us/content/local-government/data/county-municipal/2026LDSSrates.xlsx",
    },
    "fl-dor-dr15dss-2026": {
        "name": "Florida DOR, DR-15DSS discretionary sales surtax information for calendar year 2026",
        "url": "https://floridarevenue.com/Forms_library/current/dr15dss_26.pdf",
    },
}

NOTES = [
    "6% state tax plus a county surtax of 0% to 2%, so 6% to 8% depending on the county. There are no city sales taxes.",
    "Groceries are exempt from state and county tax. The surtax only applies to the first $5,000 of a single item, which doesn't matter for a household budget.",
]

STATE_RATE = 6.0
COUNTY_COL, SCHOOL_COL = 29, 39  # "Current Tax Rate" columns in the EDR workbook


def edr_surtax() -> dict[str, float]:
    rows = xlsx_rows(TAX / "FL_2026LDSSrates.xlsx")
    head = rows[8]
    if head[COUNTY_COL] != "Current" or head[SCHOOL_COL] != "Current":
        raise ValueError(f"FL: EDR workbook columns moved: {head[COUNTY_COL]!r} {head[SCHOOL_COL]!r}")
    out = {}
    for r in rows[11:]:
        if not r or not isinstance(r[0], str) or not isinstance(r[1], (int, float)):
            continue
        out[r[0].strip()] = float(r[COUNTY_COL] or 0) + float(r[SCHOOL_COL] or 0)
    return out


def dor_surtax() -> dict[str, float]:
    """County total surtax from DR-15DSS page 1 (two county columns per line)."""
    text = pdf_text(TAX / "FL_dr15dss_26.pdf").split("For 2026, the following")[0]
    out = {}
    pat = re.compile(r"(?:^|\s{2,})([A-Z][A-Za-z.\-]*(?: [A-Z][A-Za-z.\-]*)*)\s+(None|\d*\.?\d+%)")
    for line in text.splitlines():
        for m in pat.finditer(line):
            name = m.group(1).strip()
            if name in ("County", "Total"):
                continue
            out[name] = 0.0 if m.group(2) == "None" else float(m.group(2).rstrip("%"))
    return out


def county_rates(ctx) -> dict[str, float]:
    edr, dor = edr_surtax(), dor_surtax()
    if len(edr) != 67 or len(dor) != 67:
        raise ValueError(f"FL: parsed {len(edr)} EDR and {len(dor)} DOR counties, want 67")
    diff = {n: (edr[n], dor.get(n)) for n in edr if dor.get(n) != edr[n]}
    if diff:
        raise ValueError(f"FL: EDR and DR-15DSS disagree: {diff}")
    by_name = ctx.county_by_name(STATE)
    by_name[norm("Miami-Dade")] = by_name.get(norm("Miami-Dade"), "12086")
    out, missed = {}, []
    for name, surtax in edr.items():
        g = by_name.get(norm(name))
        if g is None:
            missed.append(name)
        else:
            out[g] = STATE_RATE + surtax
    if missed:
        raise ValueError(f"FL: unmatched counties {missed}")
    return out


def sales(ctx):
    rates = county_rates(ctx)
    return {z: (rates[ctx.county(z).geoid], 0.0) for z in ctx.zctas(STATE)}
