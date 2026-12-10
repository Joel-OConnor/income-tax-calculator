"""Maryland: sales tax is in simple.py. This module adds the county income tax.

Every county and Baltimore City taxes residents on Maryland taxable net income (the state base).
Rates come from Attachment 1 of the Comptroller's 2026 withholding memo. Most counties are flat;
Anne Arundel is graduated (marginal), and Frederick taxes the whole of taxable income at the rate
of the bracket it falls in. The joint brackets also apply to head of household. Municipalities
don't levy income tax, so a ZCTA takes its main county's tax. The local EITC and poverty-level
credits aren't modeled.

The memo lists counties by the Comptroller's alphabetical code (01 Allegany ... 24 Worcester,
with Baltimore County 03 and Baltimore City 04), not FIPS, so rows are matched by name.
"""

import re

from ctx import TAX, norm, pdf_text

STATE = "MD"

SOURCES = {
    "md-withholding-2026": {
        "name": "Comptroller of Maryland, 2026 Maryland State and Local Income Tax Withholding Information, Attachment 1: Local Income Tax Withholding Rates for 2026",
        "url": "https://www.marylandcomptroller.gov/content/dam/mdcomp/md/state-payroll/memos/2026/2026-maryland-state-and-local-withholding-information.pdf",
    },
}

NOTES = [
    "Every county and Baltimore City adds a local income tax on Maryland taxable income, from 2.25% (Worcester) to 3.3% (Dorchester and Kent); most charge 3.2%.",
    "Anne Arundel's rate is graduated (2.7% to 3.2%), and Frederick applies one rate (2.25% to 3.2%) to all of your taxable income based on its size.",
    "Local earned income and poverty-level credits aren't modeled.",
]

PDF = TAX / "MD_2026_withholding.pdf"
BALTIMORE_CITY = "24510"
BALTIMORE_COUNTY = "24005"
STATUSES = ("single", "mfj", "hoh")

ROW = re.compile(r"^\s*([A-Z][A-Za-z.’' ]+?(?:County|City))\s+(\d{2})\s+(.*)$")
TIER = re.compile(r"(\d\.\d\d)\s*[–-]\s*\(?\$?([\d,.]+)")
OVER = re.compile(r"(\d\.\d\d)\s*[–-]\s*\((?:over \$?([\d,]+)|\$?([\d,]+) or more)\)")


def _dollars(s: str) -> float:
    return float(s.replace(",", "").rstrip("."))


def parse():
    """{county name: rate %} for flat counties, {county name: {single: [[over, %]], mfj: ...}} for graduated."""
    lines = pdf_text(PDF).splitlines()
    start = next(i for i, l in enumerate(lines) if "Local Income Tax Withholding Rates for 2026" in l)
    rates = {}
    current, status = None, None
    for line in lines[start:]:
        if line.strip().startswith("Unknown Maryland"):
            break
        m = ROW.match(line)
        if m:
            name, _code, rest = m.groups()
            current = name.strip()
            flat = re.fullmatch(r"\s*(\d\.\d\d)\s*", rest)
            if flat:
                rates[current] = float(flat.group(1))
                current = None
                continue
            rates[current] = {}
            line = rest
        if current is None:
            continue
        if "Single" in line:
            status = "single"
            rates[current][status] = []
            continue
        if "MFJ" in line:
            status = "mfj"
            rates[current][status] = []
            continue
        o = OVER.search(line)
        t = TIER.search(line)
        if o:
            rate, over, ormore = o.groups()
            low = _dollars(over) if over else _dollars(ormore) - 1
            rates[current][status].append([low, float(rate)])
        elif t:
            rate, low = t.groups()
            low = _dollars(low)
            rates[current][status].append([0 if low <= 1 else low - 1, float(rate)])
    return rates


def income(ctx):
    rates = parse()
    names = {}
    for g, n in ctx.county_names(STATE).items():
        names[g] = "Baltimore City" if g == BALTIMORE_CITY else n
    by_norm = {}
    for name in rates:
        key = "baltimorecity" if name == "Baltimore City" else norm(name)
        by_norm[key] = name
    jurisdictions, fips_to_id, used = {}, {}, set()
    for g, n in names.items():
        key = "baltimorecity" if g == BALTIMORE_CITY else norm(n)
        if g == BALTIMORE_COUNTY:
            key = norm("Baltimore County")
        if key not in by_norm:
            raise ValueError(f"MD: no 2026 rate for {n} ({g})")
        name = by_norm[key].replace("’", "'")
        used.add(by_norm[key])
        r = rates[by_norm[key]]
        jid = f"MD-{g}"
        j = {
            "name": f"{name} income tax" if g != BALTIMORE_CITY else "Baltimore City income tax",
            "state": STATE,
            "level": "city" if g == BALTIMORE_CITY else "county",
            "base": "stateTaxableIncome",
            "source": "md-withholding-2026",
        }
        if isinstance(r, float):
            j["rate"] = round(r / 100, 6)
        else:
            br = {s: [[low, round(p / 100, 6)] for low, p in r[s]] for s in ("single", "mfj")}
            br["hoh"] = br["mfj"]
            j["brackets"] = br
            if name.startswith("Frederick"):
                j["wholeIncome"] = True
                j["note"] = "The rate for the bracket your taxable income falls in applies to all of it."
        jurisdictions[jid] = j
        fips_to_id[g] = jid
    unmatched = set(rates) - used
    if unmatched or len(jurisdictions) != 24:
        raise ValueError(f"MD: {len(jurisdictions)} jurisdictions, unmatched rows {unmatched}")
    assign = {z: [fips_to_id[ctx.county(z).geoid]] for z in ctx.zctas(STATE)}
    return jurisdictions, assign
