"""Iowa: 6% state sales tax plus the 1% local option sales tax (LOST) where each city, or the
unincorporated part of each county, has voted it in. Food for home consumption is exempt from
both. Local income tax: the school district income surtax, a percent of Iowa income tax, plus
the 1% county EMS surtax in six counties.

LOST: Iowa DOR "Status of All Jurisdictions" workbook (effective 2026-07-01, the latest posted;
no LOST changes were announced for 2026-10-01). One row per city and one "UNINCORPORATED" row
per county; the workbook says any place not listed takes the unincorporated county rate.

Surtax: Iowa DOR IA 41-027, school district numbers and surtax rates for tax year 2025, the latest
published (the 2026 list comes out around the new year). The PDF lists each district under every
county it reaches, in five columns per page; it is parsed from word positions (pdftotext -bbox).
Rates under the six starred counties include the 1% EMS surtax; the district's own rate is the
same everywhere once that is taken off. Districts are placed by point in polygon on the 2025
TIGER unified school districts and matched to the DOR list by name.
"""

import html
import re
import subprocess
from collections import defaultdict

from ctx import GEO, TAX, norm, xlsx_rows

STATE = "IA"

SOURCES = {
    "ia-lost": {
        "name": "Iowa DOR, local option sales tax status of all jurisdictions (effective 2026-07-01)",
        "url": "https://revenue.iowa.gov/media/195/download?inline",
    },
    "ia-surtax": {
        "name": "Iowa DOR, IA 41-027 Iowa counties, school district numbers, surtax rates for 2025",
        "url": "https://revenue.iowa.gov/media/4382/download",
    },
    "ia-unsd": {
        "name": "Census TIGER/Line 2025, unified school districts, Iowa",
        "url": "https://www2.census.gov/geo/tiger/TIGER2025/UNSD/tl_2025_19_unsd.zip",
    },
}

NOTES = [
    "Sales tax is 6% plus a 1% local option tax in most cities and counties. Groceries are exempt.",
    "Residents also owe a school district surtax, a percent of their Iowa income tax (0% to 20%), plus 1% more in Appanoose, Cass, Pocahontas, Sac, Shelby and Winnebago counties.",
    "Surtax rates are the 2025 list, the latest Iowa has published, and the school district is placed by the ZIP's center.",
]

EMS_COUNTIES = {"19007", "19029", "19151", "19161", "19165", "19189"}  # starred in IA 41-027

# DOR district number -> TIGER name, where the names differ beyond the usual suffixes.
SD_ALIASES = {
    "1080": "Central Community School District",  # DOR "Central Clayton" (Elkader)
    "1337": "College Community School District",
}


# Workbook spellings that differ from the Census place. Small cities missing from the workbook
# (Craig, Hepburn, Pioneer, Randalia, Swan; Conway disincorporated 2026-04-01) take the
# unincorporated county rate, as the workbook says. Saylorville (Polk) is not a city.
LOST_ALIASES = {"YESSDALE": "Truesdale"}


def _lost(ctx):
    """{(county FIPS, norm(city) or None): LOST %}."""
    rows = xlsx_rows(TAX / "IA_status_all_jurisdictions.xlsx", "LOST by City")
    head = next(i for i, r in enumerate(rows) if r[0] == "County" and r[2] == "City")
    cby = ctx.county_by_name(STATE)
    out = {}
    for r in rows[head + 1:]:
        if not isinstance(r[0], int) or not r[2]:
            continue
        fips = cby.get(norm(r[1]))
        if fips is None or fips != f"19{2 * r[0] - 1:03d}":
            raise ValueError(f"IA: county {r[0]} {r[1]} -> {fips}")
        has = str(r[3]).strip().upper() == "YES"
        rate = r[6] if r[2].strip().upper() == "UNINCORPORATED" else r[5]
        pct = round(float(rate) * 100, 4) if has and isinstance(rate, (int, float)) else 0.0
        total = float(str(r[7]).strip("%"))
        if abs(6 + pct - total) > 1e-9:
            raise ValueError(f"IA: {r[1]} {r[2]} total {r[7]} vs LOST {pct}")
        city = LOST_ALIASES.get(r[2].strip().upper(), r[2])
        key = None if r[2].strip().upper() == "UNINCORPORATED" else norm(city)
        out[(fips, key)] = pct
    return out


def sales(ctx):
    lost = _lost(ctx)
    out = {}
    for z in ctx.zctas(STATE):
        c = ctx.county(z).geoid
        p = ctx.place(z)
        rate = lost[(c, None)]
        if p:
            k = norm(p.name)
            if (c, k) in lost:
                rate = lost[(c, k)]
            else:  # a city split across counties: use its row in another of the ZCTA's counties
                for a in ctx.counties(z):
                    if (a.geoid, k) in lost:
                        rate = lost[(a.geoid, k)]
                        break
        out[z] = (6.0 + rate, 0.0)
    return out


def _surtax_rows():
    """[(county number, starred, district number, rate %, name)] from IA 41-027."""
    t = subprocess.run(["pdftotext", "-bbox", str(TAX / "IA_school_surtax.pdf"), "-"], check=True,
                       capture_output=True, text=True).stdout
    rows = []
    for pg in t.split("<page ")[1:]:
        words = [(float(x), float(y), html.unescape(w)) for x, y, w in
                 re.findall(r'<word xMin="([\d.]+)" yMin="([\d.]+)"[^>]*>([^<]*)</word>', pg)]
        starts = []
        for s in sorted({round(x) for x, y, w in words if re.fullmatch(r"\d\d-[A-Z].*", w)}):
            if not starts or s - starts[-1] > 30:
                starts.append(s)
        cols = defaultdict(list)
        for x, y, w in words:
            if y < 38:  # title
                continue
            cols[max([i for i, s in enumerate(starts) if s <= x + 2] or [0])].append((y, x, w))
        for c, ws in cols.items():
            ws.sort()
            pcts = [(y, x, int(w[:-1])) for y, x, w in ws if re.fullmatch(r"\d{1,2}%", w)]
            county = None
            for y, x, w in ws:
                m = re.fullmatch(r"(\d\d)-[A-Z].*?(\*?)", w)
                if m and x < starts[c] + 5:
                    county = (int(m.group(1)), m.group(2) == "*")
                elif re.fullmatch(r"\d{4}", w) and x < starts[c] + 5:
                    same = [(px, r) for py, px, r in pcts if abs(py - y) < 3 and px > x]
                    if len(same) != 1 or county is None:
                        raise ValueError(f"IA surtax: can't read district {w}")
                    rx, rate = same[0]
                    nm = " ".join(ww for yy, xx, ww in ws if abs(yy - y) < 3 and x < xx < rx)
                    if not nm:  # long names wrap onto the lines above and below the number
                        nm = " ".join(ww for yy, xx, ww in ws if 0 < abs(yy - y) < 9 and x < xx < rx and not re.search(r"\d", ww))
                    rows.append((county[0], county[1], w, rate, nm))
    return rows


def _sd_key(name: str) -> str:
    s = name.lower()
    for drop in ("community school district", "consolidated school district", "independent school district", "independent"):
        s = s.replace(drop, "")
    s = re.sub(r"\bmount\b", "mt", s)
    s = re.sub(r"\b(county|co)\b", "", s)
    return re.sub(r"[^a-z0-9]", "", s)


def income(ctx):
    rows = _surtax_rows()
    if len({r[0] for r in rows}) != 99 or sorted({r[0] for r in rows if r[1]}) != [4, 15, 76, 81, 83, 95]:
        raise ValueError("IA surtax: county headers not read")
    base, names = {}, {}
    for _, starred, num, rate, nm in rows:
        own = rate - (1 if starred else 0)
        if base.setdefault(num, own) != own:
            raise ValueError(f"IA surtax: district {num} has rates {base[num]} and {own}")
        names.setdefault(num, re.sub(r"- ", "-", nm))
    by_key = {_sd_key(n): num for num, n in names.items()}
    for num, tiger in SD_ALIASES.items():
        by_key[_sd_key(tiger)] = num

    joined = ctx.join_points(STATE, GEO / "tl_2025_19_unsd.zip", ["GEOID", "NAME"])
    unmatched = sorted({v["NAME"] for v in joined.values() if _sd_key(v["NAME"]) not in by_key})
    if unmatched:
        raise ValueError(f"IA surtax: TIGER districts with no DOR match: {unmatched}")

    jurisdictions, assign = {}, {}
    for z in ctx.zctas(STATE):
        v = joined.get(z)
        if not v:
            continue
        num = by_key[_sd_key(v["NAME"])]
        ems = ctx.county(z).geoid in EMS_COUNTIES
        pct = base[num] + (1 if ems else 0)
        if pct == 0:
            continue
        jid = f"IA-sd-{num}" + ("-ems" if ems else "")
        if jid not in jurisdictions:
            jurisdictions[jid] = {
                "name": f"{names[num]} school district surtax" + (" plus county EMS surtax" if ems else ""),
                "state": STATE,
                "level": "school",
                "base": "stateTax",
                "rate": pct / 100,
                "source": "ia-surtax",
                "note": "Percent of Iowa income tax, 2025 rate" + (", including the 1% county EMS surtax" if ems else ""),
            }
        assign[z] = [jid]
    return jurisdictions, assign
