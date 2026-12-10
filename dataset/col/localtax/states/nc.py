"""North Carolina: sales tax is set by county (NCDOR rate list effective 2026-07-01, still current
on 2026-10-01). There are no city sales taxes, so a ZCTA takes its main county's rate whether or
not it's incorporated. Qualifying food is exempt from the 4.75% state tax but pays the 2% local
rate in every county; the Article 46 quarter cent, the transit half cent and Mecklenburg's new 1%
don't apply to food. No local income taxes."""

from ctx import TAX, csv_rows, norm

STATE = "NC"

SOURCES = {
    "nc-dor-rates-2026-07": {
        "name": "NCDOR, total current sales and use tax rates effective July 1, 2026 (CSV)",
        "url": "https://files.nc.gov/dor/2026-07/Total%20Current%20S%26U%20Tax%20Rates%20Effective%207-1-2026.csv?VersionId=ElqhJ0.mOvx4XuJtmdTrZPSRs4.e4adM",
    },
    "nc-dor-mecklenburg": {
        "name": "NCDOR, important notice: Mecklenburg County sales and use tax increase (food stays at 2%)",
        "url": "https://www.ncdor.gov/taxes-forms/sales-and-use-tax/other-sales-and-use-tax-resources/important-notices-issued-sales-and-use-tax-division/important-notice-mecklenburg-county-sales-and-use-tax-increase",
    },
}

NOTES = [
    "Rates are set by county: 6.75% or 7% in most, 7.25% in Wake, 7.5% in Durham and Orange, and 8.25% in Mecklenburg since July 2026.",
    "Groceries pay a 2% local tax everywhere. Local prepared-meals taxes in a few places aren't included.",
]

GROCERY = 2.0


def county_rates(ctx) -> dict[str, float]:
    """{county FIPS: total general rate %} from the NCDOR CSV."""
    by_name = ctx.county_by_name(STATE)
    out, missed = {}, []
    for row in csv_rows(TAX / "NC_rates_2026-07-01.csv")[1:]:
        if not row or not row[0].strip():
            continue
        name, rate = row[0].strip(), float(row[1].strip().rstrip("*").rstrip("%"))
        g = by_name.get(norm(name))
        if g is None:
            missed.append(name)
            continue
        out[g] = rate
    if missed or len(out) != 100:
        raise ValueError(f"NC: {len(out)} counties matched; unmatched {missed}")
    return out


def sales(ctx):
    rates = county_rates(ctx)
    return {z: (rates[ctx.county(z).geoid], GROCERY) for z in ctx.zctas(STATE)}
