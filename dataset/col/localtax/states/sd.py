"""South Dakota: 4.2% state rate plus municipal general sales and use taxes.

Rates come from the DOR's July-December 2026 municipal / special jurisdiction tax schedule.
Only the general municipal tax rows (code ending -2, codes outside 408-418) count; the 1%
municipal gross receipts tax (-1) covers lodging, alcohol, prepared food and admissions only.
Tribal special jurisdiction taxes (codes 408-418) replace rather than add to state and municipal
tax on reservations under state-tribal agreements, and are left out. McCook Lake reports under
North Sioux City and isn't a 2020 Census place. Witten is the Census place New Witten.
57049 stays at 4.2%: most of its residents live in Dakota Dunes (an unincorporated CDP, ACS
3,936) and the countryside, not North Sioux City (3,045).

Matching ZCTAs: a ZCTA takes the rate most of its residents pay, estimated from ACS 2024
population (`resident_by_rate` and `resident_estimate` in nd.py), because SD town
ZIPs reach far into ranch land (Rapid City is 44% of 57701's land but most of its residents).
Where nobody is estimated to live, the municipal tax applies when the town covers most of the
land. SD taxes groceries at the full state and municipal rate.
County taxes (0.5% in six counties) start 2027-01-01, after this snapshot. No local income taxes.
"""

from __future__ import annotations

import re
from collections import defaultdict

from ctx import TAX, norm, xlsx_rows
from states.nd import resident_by_rate

STATE = "SD"
STATE_RATE = 4.2  # 2023 HB 1137, through 2027-06-30 (DOR sales and use tax page)

SOURCES = {
    "sd-dor-muni-schedule-2026-07": {
        "name": "South Dakota DOR, municipal / special jurisdiction tax schedule, July-December 2026",
        "url": "https://dor.sd.gov/media/jrmivhcu/municipal-sj-tax-schedule-2026-07.xlsx",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell whether most of a ZIP's residents live inside a town",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "sd-dor-sales": {
        "name": "South Dakota DOR, sales and use tax (4.2% state rate)",
        "url": "https://dor.sd.gov/businesses/taxes/sales-use-tax/",
    },
}

NOTES = [
    "Rates are the 4.2% state tax plus a municipal tax, almost always 2% (6.2% in Sioux Falls and Rapid City), inside town limits.",
    "A ZIP gets the municipal tax when most of its residents live inside the town (estimated from Census population), so homes outside town limits in a town ZIP pay 2% less than shown, and town residents in a mostly rural ZIP pay 2% more.",
    "Groceries are taxed at the full rate. Tribal sales and excise taxes on reservations are left out, and the new 0.5% county taxes start in 2027.",
]

ALIASES = {"witten": "newwitten"}


def _schedule() -> dict[str, float]:
    out = {}
    for row in xlsx_rows(TAX / "SD_municipal_tax_schedule_2026-07.xlsx"):
        for o in (0, 5):
            name, code, _, pct = row[o : o + 4]
            if isinstance(code, str) and re.fullmatch(r"\d{3}-2", code.strip()) and not 408 <= int(code[:3]) <= 418:
                out[name.replace("*", "").strip()] = round(pct * 100, 4)
    return out


def sales(ctx):
    muni = _schedule()
    assert len(muni) == 254, len(muni)
    by_name = defaultdict(list)
    for g, n in ctx.place_names(STATE).items():
        by_name[norm(n)].append(g)
    rate = {}
    for name, pct in muni.items():
        key = ALIASES.get(norm(name), norm(name))
        gs = by_name.get(key, [])
        if len(gs) != 1:
            raise ValueError(f"SD: {name!r} matches {gs}")
        rate[gs[0]] = pct
    def rate_of(_county: str, place: str | None):
        g = round(STATE_RATE + rate.get(place, 0.0), 4)
        return (g, g)

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        out[z] = resident_by_rate(ctx, STATE, z, rate_of, rate_of("", p.geoid if p else None))
    return out
