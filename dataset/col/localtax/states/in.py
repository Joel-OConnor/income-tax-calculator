"""Indiana: no local sales tax (simple.py). Every one of the 92 counties levies a local income
tax (LIT) on residents' Indiana adjusted gross income less the state exemptions, which is the
state taxable income base. Rates come from DOR Departmental Notice #1, table 'Indiana County
Tax Rates: Effective Oct. 1, 2026'. The notice's county codes 01-92 are DOR's alphabetical
order, so counties are matched to FIPS by name, not by code. Cities and towns can't levy an
income tax until 2029 (HEA 1210-2026 delayed the SEA 1 overhaul a year).
"""

import re

from ctx import TAX, norm, pdf_text

STATE = "IN"

SOURCES = {
    "in-dor-dn01": {
        "name": "Indiana DOR, Departmental Notice #1, county tax rates effective Oct. 1, 2026",
        "url": "https://www.in.gov/dor/files/dn01.pdf",
    },
}

NOTES = [
    "Every county taxes residents' Indiana taxable income, from 0.5% (Porter) to 3% (Randolph).",
    "Rates are from DOR's withholding notice effective Oct. 1, 2026; Boone changed from 1.7% to 1.71% that day, so its 2026 return rate may differ slightly.",
]


def county_rates() -> dict[str, float]:
    """{county name: rate} from the two-column table on the notice's rate page."""
    text = pdf_text(TAX / "IN_dn01.pdf")
    text = text[text.index("Indiana County Tax Rates: Effective") :]
    pat = re.compile(r"([A-Z][A-Za-z. ]+?)\s+(\d{2})\s+(0\.\d+)\*?")
    out = {}
    for line in text.splitlines():
        for m in pat.finditer(line):
            out[m.group(1).strip()] = float(m.group(3))
    if len(out) != 92:
        raise ValueError(f"IN: parsed {len(out)} county rates, want 92")
    return out


def income(ctx):
    by_name = ctx.county_by_name(STATE)
    jurisdictions, fips_to_id, missed = {}, {}, []
    for name, rate in county_rates().items():
        g = by_name.get(norm(name))
        if g is None:
            missed.append(name)
            continue
        jid = f"IN-{norm(name)}"
        jurisdictions[jid] = {
            "name": f"{name} County local income tax",
            "state": STATE,
            "level": "county",
            "base": "stateTaxableIncome",
            "rate": rate,
            "source": "in-dor-dn01",
        }
        fips_to_id[g] = jid
    if missed or len(fips_to_id) != 92:
        raise ValueError(f"IN: {len(fips_to_id)} counties matched; unmatched {missed}")
    assign = {z: [fips_to_id[ctx.county(z).geoid]] for z in ctx.zctas(STATE)}
    return jurisdictions, assign
