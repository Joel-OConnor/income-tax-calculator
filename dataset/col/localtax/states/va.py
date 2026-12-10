"""Virginia: every sales tax rate is set by county or independent city (each is its own
county-equivalent with a 51xxx FIPS code). Towns inherit their county's rate. The Tax
Department's locality codes are the FIPS codes.

A ZCTA takes the rate most of its residents pay. ZIPs around independent cities often reach
far into the surrounding county (23834 Colonial Heights is 68% Chesterfield by land but mostly
Colonial Heights city by residents), so land share alone picks the wrong side. Residents of
each county part are estimated from the ACS 2024 population of each place and of each
magisterial district's area outside places (see ny.resident_estimate). Near ties (under 1.15
to 1) and empty ZIPs fall back to the county with the most land.

Food for home consumption and essential hygiene products pay 1% everywhere (the local 1%;
the state share is 0 since 2023-01-01). The regional and school-construction add-ons don't
apply to food. No local income taxes.
"""

from collections import defaultdict

from ctx import TAX, norm, xlsx_rows
from states.ny import SOURCES as NY_SOURCES, most_residents, resident_estimate

STATE = "VA"

SOURCES = {
    "va-rates-by-locality": {
        "name": "Virginia Department of Taxation, sales and use tax rates by locality by date (sheet 'Jan 2026 - Present')",
        "url": "https://www.tax.virginia.gov/sites/default/files/inline-files/sales-and-use-tax-rates-by-locality-by-date.xlsx",
    },
    "acs-b01003": NY_SOURCES["acs-b01003"],
}

NOTES = [
    "Rates are set by county or independent city: 5.3% in most places, 6% in Northern Virginia, Hampton Roads and Central Virginia, 6.3% in eight localities with a school construction tax, and 7% in the Historic Triangle.",
    "Groceries and hygiene products pay 1% everywhere.",
    "School construction taxes approved in November 2026 aren't in effect yet and are left out.",
    "A ZIP that crosses a county or independent city line gets the rate where most of its residents live (estimated from Census population).",
]

FILE = TAX / "VA_rates_by_locality_by_date.xlsx"
SHEET = "Jan 2026 - Present"  # covers 2026-10-01 (file last modified 2026-08-28)


def rates(ctx) -> dict[str, tuple[float, float]]:
    """{county FIPS: (general %, food %)} from the current sheet, checked against Census names."""
    names = ctx.county_names(STATE)
    out = {}
    header = False
    for row in xlsx_rows(FILE, SHEET):
        if row[1] == "Name" and row[2] == "Code":
            header = True
            continue
        if not header or row[2] is None:
            continue
        fips = str(int(row[2]))
        if fips not in names:
            raise ValueError(f"VA: locality code {fips} ({row[1]}) is not a Census county")
        # The 'Name' cell sometimes carries the code too ('Essex 51057').
        label = norm(str(row[1]).replace(fips, ""))
        if label != norm(names[fips]):
            raise ValueError(f"VA: {fips} is {row[1]!r} in the file but {names[fips]!r} in Census")
        out[fips] = (round(float(row[3]) * 100, 4), round(float(row[4]) * 100, 4))
    missing = set(names) - set(out)
    if missing:
        raise ValueError(f"VA: no rate for {sorted(missing)}")
    return out


def sales(ctx):
    table = rates(ctx)
    out = {}
    for z in ctx.zctas(STATE):
        by_sub, _ = resident_estimate(ctx, STATE, z)
        weights: dict = defaultdict(float)
        for sub, n in by_sub.items():
            if sub[:5] in table:
                weights[table[sub[:5]]] += n
        out[z] = most_residents(weights, table[ctx.county(z).geoid])
    return out
