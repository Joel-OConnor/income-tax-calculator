"""Minnesota: combined state + local sales tax by ZIP+4 from the DOR rate spreadsheet.

The Q4 2026 spreadsheet ('Tax Rate Lookup 2026Q4' sheet) lists ZIP+4 range starts in order;
each range runs up to the next row's start. Each row carries the combined rate in effect
10/01/26 (state, county, transit, metro, city, St. Cloud Area, sanitary district). A ZCTA takes
the rate covering the most ZIP+4 codes within its 5-digit ZIP. Codes before the ZIP's first row
are carried over from the previous ZIP's last row (the sheet's own VLOOKUP rule). They count only
when that row's taxes (its 'Applicable Local Taxes' text) also appear on a row starting inside the
ZIP, or when no row starts in the ZIP at all. So 56710 Alvarado keeps its carried 'State' codes,
while 55036 doesn't inherit Dakota County's transit tax from 55033. Food for home consumption is
exempt from state and local tax.
No local income taxes.
"""

from __future__ import annotations

from collections import Counter, defaultdict

from ctx import TAX, xlsx_rows

STATE = "MN"

SOURCES = {
    "mn-dor-zip4-2026q4": {
        "name": "Minnesota Department of Revenue, sales tax rate spreadsheet by ZIP+4, Q4 2026",
        "url": "https://www.revenue.state.mn.us/sites/default/files/2026-08/mn-zip-code-search-2026q4.xlsx",
    },
}

NOTES = [
    "Rates combine the 6.875% state tax with county, transit, metro area and city sales taxes, taken from the state's ZIP+4 rate table. Where a ZIP is split, the rate covering most of its ZIP+4 codes is used.",
    "Groceries are exempt. Lodging and food and beverage taxes some cities add on restaurants aren't included.",
]


def sales(ctx):
    rows = sorted(
        (int(r[0]), r[2], str(r[1] or "").strip())
        for r in xlsx_rows(TAX / "MN_zip_code_search_2026q4.xlsx", "Tax Rate Lookup 2026Q4")
        if isinstance(r[0], int)
    )
    own: dict[int, set[str]] = defaultdict(set)  # tax labels on rows starting inside each ZIP
    for s, _, label in rows:
        own[s // 10000].add(label)
    weight: dict[str, Counter] = defaultdict(Counter)
    for (s, rate, label), (nxt, _, _) in zip(rows, rows[1:] + [(10**9, None, "")]):
        if not isinstance(rate, float):  # "Not Minnesota"
            continue
        pct = round(rate * 100, 4)
        a = s
        while a < nxt:
            z = a // 10000
            end = min(nxt, (z + 1) * 10000)
            if z == s // 10000 or z not in own or label in own[z]:
                weight[f"{z:05d}"][pct] += end - a
            a = end
    out = {}
    for z in ctx.zctas(STATE):
        if z not in weight:
            raise ValueError(f"MN: ZCTA {z} not in the ZIP+4 table")
        out[z] = (weight[z].most_common(1)[0][0], 0.0)
    return out
