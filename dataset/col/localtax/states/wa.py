"""Washington: sales tax by DOR location code, 2026 Q4 (2026-10-01 to 2026-12-31).

DOR publishes a polygon for every location code (cities, unincorporated county remainders,
and their RTA / non-RTA and PTBA splits, plus tribal areas) and a table of each code's total
rate. Each ZCTA's interior point is placed in a location-code polygon, and the code's total
(state 6.5% plus local) is the rate. Food and food ingredients are exempt from state and local
sales tax (RCW 82.08.0293).
"""

from __future__ import annotations

import csv
import io
import zipfile

from ctx import TAX

STATE = "WA"
SHAPES = TAX / "WA_LOCCODE_PUBLIC_26Q4.zip"
RATES = TAX / "WA_Rates_26Q4.zip"

SOURCES = {
    "wa-dor-loccode-26q4": {
        "name": "Washington DOR, sales tax location code boundaries, 2026 Q4",
        "url": "https://dor.wa.gov/sites/default/files/2026-08/LOCCODE_PUBLIC_26Q4.zip",
    },
    "wa-dor-rates-26q4": {
        "name": "Washington DOR, location codes and tax rates, 2026 Q4",
        "url": "https://dor.wa.gov/sites/default/files/2026-08/Rates_26Q4.zip",
    },
}

NOTES = [
    "Rates are by DOR location code for 2026 Q4: 6.5% state plus city, county, transit and Sound Transit levies, from about 7.6% to 10.7%.",
    "Each ZIP takes the rate at its center point, so a ZIP split between a city and unincorporated land shows one of the two (e.g. 98901 Yakima and 99301 Pasco show the county rate, 0.4 to 0.8 points under the city's).",
    "Groceries are exempt from state and local sales tax. Several 0.1% local increases start 2027-01-01 and aren't included.",
]


def _rates() -> dict[str, float]:
    with zipfile.ZipFile(RATES) as zf:
        text = zf.read(next(n for n in zf.namelist() if n.lower().endswith(".csv"))).decode("utf-8-sig")
    out = {}
    for row in csv.DictReader(io.StringIO(text)):
        if not (row["Effective Date"] <= "20261001" <= row["Expiration Date"]):
            continue
        out[row["Code"].strip().zfill(4)] = round(float(row["Rate"]) * 100, 4)
    return out


def sales(ctx):
    rates = _rates()
    joined = ctx.join_points(STATE, SHAPES, ["LOCCODE"])
    out, unmatched = {}, []
    for z in ctx.zctas(STATE):
        code = (joined.get(z) or {}).get("LOCCODE", "").strip().zfill(4)
        if code not in rates:
            unmatched.append((z, code))
            continue
        out[z] = (rates[code], 0.0)
    if unmatched:
        raise ValueError(f"WA: no rate for location codes {unmatched[:10]}")
    return out
