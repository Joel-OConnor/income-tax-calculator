"""New Mexico: gross receipts tax by location code, July 2026 to June 2027.

TRD's GRT district layer (hosted by UNM RGIS) has one polygon per location code with the
combined rate (state 4.875% plus county and municipal increments) in grt_rate. Each ZCTA's
interior point is placed in a polygon. Since 2025 local GRT changes take effect only on July 1,
so this schedule is the one in effect on 2026-10-01.

Pueblo and tribal polygons carry the rate a non-tribal seller charges there. Isleta Pueblo
has grt_rate 0 and its rate in grt_rate2 (the layer's "GRT Rate Isleta Pueblo Class 2").
Food sold at retail food stores is deductible from the whole GRT (NMSA 7-9-92).
"""

from __future__ import annotations

import struct
import zipfile

from ctx import TAX, norm

STATE = "NM"
ZIP = TAX / "NM_GRT_2026-07_2027-06.zip"

SOURCES = {
    "nm-grt-layer": {
        "name": "NM Taxation and Revenue Department, gross receipts tax districts and rates, July 2026 to June 2027 (RGIS)",
        "url": "https://gstore.unm.edu/apps/rgis/datasets/9c374cf7-70a3-434d-af2a-a7f84547315b/New_Mexico_gross_receipts_tax_July_2026_June_2027.original.zip",
    },
    "nm-trd-grt": {
        "name": "NM Taxation and Revenue Department, gross receipts tax overview",
        "url": "https://www.tax.newmexico.gov/businesses/gross-receipts-overview/",
    },
}

NOTES = [
    "New Mexico's gross receipts tax is set by location code: 4.875% state plus county and city increments, from 5.25% to about 9.4%.",
    "Each ZIP takes the rate at its center point, so a ZIP split between a city and the county around it shows one of the two. In big ZIPs around Santa Fe, Rio Rancho, Farmington, Roswell, Hobbs and Carlsbad that's the lower county rate, 1 to 2.5 points under the city's.",
    "Groceries are deductible from the whole tax. The tax also covers most services, which isn't modeled.",
]


def _dbf(path) -> list[dict]:
    """Records of the layer's .dbf (dBase III), read straight from the zip."""
    with zipfile.ZipFile(path) as zf:
        data = zf.read(next(n for n in zf.namelist() if n.lower().endswith(".dbf")))
    n, hlen, rlen = struct.unpack("<IHH", data[4:12])
    fields, pos = [], 32
    while data[pos] != 0x0D:
        name = data[pos:pos + 11].split(b"\0")[0].decode()
        fields.append((name, data[pos + 16]))
        pos += 32
    out = []
    for i in range(n):
        rec = data[hlen + i * rlen: hlen + (i + 1) * rlen]
        if rec[:1] == b"*":
            continue
        row, p = {}, 1
        for name, size in fields:
            row[name] = rec[p:p + size].decode("latin-1").strip()
            p += size
        out.append(row)
    return out


def _rate(r: dict) -> float:
    g = float(r.get("grt_rate") or 0)
    return g if g > 0 else float(r.get("grt_rate2") or 0)


def sales(ctx):
    remainder = {}
    for r in _dbf(ZIP):
        # Los Alamos is one city-county with a single code (32-032).
        if r["name"].startswith("Remainder of County") or r["name"].startswith("Los Alamos City and County"):
            remainder[norm(r["county"])] = _rate(r)
    by_county = ctx.county_by_name(STATE)
    missing = set(by_county) - set(remainder)
    if missing:
        raise ValueError(f"NM: no remainder-of-county rate for {sorted(missing)}")

    joined = ctx.join_points(STATE, ZIP, ["name", "county", "grt_rate", "grt_rate2"])
    out = {}
    for z in ctx.zctas(STATE):
        r = joined.get(z)
        rate = _rate(r) if r else 0
        if not rate:  # point outside every polygon: the county's remainder rate
            rate = remainder[norm(ctx.county(z).name)]
        out[z] = (rate, 0.0)
    return out
