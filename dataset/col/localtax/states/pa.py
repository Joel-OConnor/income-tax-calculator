"""Pennsylvania: sales tax is in simple.py. This module adds the local taxes on residents' pay.

Earned income tax (Act 32): every municipality and school district may tax residents' earned
income. DCED's official register lists one row per PSD code (a municipality x school district
pair) with the municipal resident rate, the school district rate and their total. No school
district levies a personal income tax in the 2026 register, so the total is all EIT.

Matching: every acre of Pennsylvania is in a municipality, and Census county subdivisions are
those municipalities, so a ZCTA takes the municipality most of its residents live in, estimated
from ACS 2024 population (`resident_estimate` in nd.py). City ZIPs reach far into townships
(Wilkes-Barre is 5% of 18702's land but about two thirds of its residents), so the land rule gave
those ZIPs a rural township's rate. Where nobody is estimated to live, the municipality covering
the most of the ZCTA's land decides (falling back to the next one if that municipality isn't in
the register). Register rows are matched to
Census county subdivisions by county, normalized name and kind (township, borough, city, town).
When the municipality is split between school districts, the ZCTA's interior point is placed in
a 2025 TIGER unified school district and the row whose district name matches best is used. If
the point sits outside all of that municipality's districts (it lands in a neighbouring
municipality), the municipality's district covering the most of the ZCTA's outline is used.

Philadelphia isn't in Act 32. Its resident wage tax is 3.74% to June 30, 2026 and 3.735% from
July 1, 2026, so a calendar-2026 year is taxed at about 3.7375% if pay is even through the year.

Local services tax: a flat yearly tax (usually $52, $10 or $0; up to $156 in distressed
cities) where you work (situs work), taken from the work ZIP when one is given.

Work location: EIT rows are situs both with the register's municipal non-resident rate and
credit group PA-eit, so someone working elsewhere pays the higher of the home resident rate
and the work place's non-resident rate (Act 32 withholds the higher). Philadelphia's wage tax
joins the same group: a non-resident pays the non-resident rate there, assumed credited
against the home EIT. Where it is over $10, anyone earning
under $12,000 (or the register's higher low-income exemption) is exempt.
"""

import csv
import difflib
import json
import re
import subprocess
import zipfile
from collections import defaultdict

from ctx import GEO, RAW, REPO, TAX, WORK, norm, xls_rows
from states.nd import resident_estimate

STATE = "PA"

SOURCES = {
    "pa-dced-eit-register-2026": {
        "name": "PA DCED Municipal Statistics, EIT/PIT/LST tax register (official rates as of June 15, 2026)",
        "url": "https://apps.dced.pa.gov/munstats-public/ReportToPdf.aspx?report=EitWithCollector_Dyn_Excel&paramList=O;2026",
    },
    "phila-wage-tax": {
        "name": "City of Philadelphia Department of Revenue, Wage Tax (employers) rate table",
        "url": "https://www.phila.gov/services/payments-assistance-taxes/business-taxes/wage-tax-employers/",
    },
    "census-tiger-2025-unsd-pa": {
        "name": "US Census Bureau, TIGER/Line 2025 unified school districts, Pennsylvania",
        "url": "https://www2.census.gov/geo/tiger/TIGER2025/UNSD/tl_2025_42_unsd.zip",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which municipality most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "census-cb-2020-zcta": {
        "name": "US Census Bureau, 2020 cartographic boundary file, ZIP Code Tabulation Areas (1:500,000)",
        "url": "https://www2.census.gov/geo/tiger/GENZ2020/shp/cb_2020_us_zcta520_500k.zip",
    },
}

NOTES = [
    "Most residents pay 1% of earned income to their municipality and school district; it reaches 3% in Pittsburgh and 3.4% in Scranton. Rates are the July 1, 2026 register, so the few places that changed on July 1 show the new rate.",
    "A ZIP gets the rate of the municipality most of its residents live in (estimated from Census population), so township residents in a city ZIP may pay less than shown.",
    "Philadelphia residents pay its wage tax instead, 3.7375% for 2026 (3.74% before July 1, 3.735% after).",
    "If you work somewhere else, you pay the higher of your home rate and the work place's non-resident rate (Philadelphia 3.4275% for 2026), and the work place's local services tax.",
    "The local services tax is a flat yearly amount (usually $52) that people earning under $12,000 don't owe. Per capita taxes and the few municipal low-income EIT exemptions aren't modeled.",
]

REGISTER = TAX / "PA_eit_register_2026.xls"
UNSD = GEO / "tl_2025_42_unsd.zip"
ZCTA_SHAPES = RAW / "cb_2020_us_zcta520_500k.zip"
PHILADELPHIA = "42101"
PHILLY_RATE = (0.0374 + 0.03735) / 2  # half the year at each rate (phila.gov wage tax table)
PHILLY_NR_RATE = (0.0343 + 0.03425) / 2  # non-resident: 3.43% from July 1, 2025, 3.425% from July 1, 2026

# Census 2020 names that differ from the register.
ALIASES = {
    "4210779120": ("54", "upper mahantango", "twp"),  # Census "Upper Mahantongo", register "Upper Mahantango"
    "4203367792": ("17", "dubois", "city"),  # Sandy township merged into the City of DuBois in 2024
    # Wheatland borough is gone from the register; Hermitage city now has a Farrell Area SD part,
    # which is where Wheatland was, so it is treated as merged into Hermitage.
    "4208584376": ("43", "hermitage", "city"),
}
KINDS = {"TWP": "twp", "TOWNSHIP": "twp", "BORO": "boro", "BOROUGH": "boro", "CITY": "city", "TOWN": "town"}
CENSUS_KINDS = {"township": "twp", "borough": "boro", "city": "city", "town": "town", "municipality": None}


def _title(s: str) -> str:
    return " ".join(w if w in ("SD",) else w.capitalize() for w in s.split())


# Register abbreviations spelled out, so register and TIGER district names compare alike.
SD_ABBREV = {"mt": "mount", "st": "saint", "northn": "northern", "strousbg": "stroudsburg", "turkeyft": "turkeyfoot", "vlly": "valley"}
# TIGER 2025 still carries the pre-2022 name of River Valley SD (Blairsville-Saltsburg merged and renamed).
SD_ALIASES = {"blairsvillesaltsburg": "rivervalley"}


def _sd_key(s: str) -> str:
    s = s.lower().replace(".", "").replace("s d", " ").replace("school district", " ")
    s = re.sub(r"[a-z]+", lambda m: SD_ABBREV.get(m.group(), m.group()), s)
    s = re.sub(r"\b(sd|area|a|comm|community|joint|regional|regn|reg|school|sch|district|dist|township|twp|borough|boro|county|co)\b", " ", s)
    s = re.sub(r"[^a-z]", "", s)
    return SD_ALIASES.get(s, s)


def sd_overlap(zctas):
    """{ZCTA: {TIGER district name: area}} for the given ZCTAs, from the 2020 ZCTA outlines (mapshaper -union)."""
    zctas = sorted(zctas)
    if not zctas:
        return {}
    WORK.mkdir(parents=True, exist_ok=True)
    out_csv = WORK / f"overlap_PA_unsd_{'_'.join(zctas)}.csv"
    if not out_csv.exists():
        zdir = WORK / ZCTA_SHAPES.stem
        if not zdir.exists():
            with zipfile.ZipFile(ZCTA_SHAPES) as zf:
                zf.extractall(zdir)
        sdir = WORK / UNSD.stem
        if not sdir.exists():
            with zipfile.ZipFile(UNSD) as zf:
                zf.extractall(sdir)
        cmd = [
            "npx", "--no-install", "-w", "dataset", "mapshaper",
            "-i", str(next(zdir.rglob("*.shp"))), "name=z",
            "-filter", f"{json.dumps(zctas)}.indexOf(GEOID20) > -1",
            "-proj", "wgs84",
            "-i", str(next(sdir.rglob("*.shp"))), "name=sd",
            "-proj", "wgs84",
            "-union", "target=z,sd", "fields=GEOID20,NAME",
            "-each", "a = this.area",
            "-filter", "!!GEOID20 && !!NAME && a > 0",
            "-o", str(out_csv),
        ]
        subprocess.run(cmd, cwd=REPO, check=True, capture_output=True, text=True)
    out = defaultdict(lambda: defaultdict(float))
    with open(out_csv) as f:
        for r in csv.DictReader(f):
            out[r["GEOID20"]][r["NAME"]] += float(r["a"])
    return out


def register():
    """{municipality ID: [row dicts]}, plus each municipality's (county code, name key, kind)."""
    rows = xls_rows(REGISTER)
    head = rows[1]
    col = {h.strip(): i for i, h in enumerate(head)}
    munis = defaultdict(list)
    for r in rows[2:]:
        if not r[0]:
            continue
        g = lambda k: r[col[k]]  # noqa: E731
        words = g("Municipality").split()
        kind = KINDS[words[-1]]
        munis[g("Municipality ID")].append(
            {
                "county": g("County"),
                "muni": g("Municipality"),
                "name": norm(" ".join(words[:-1])),
                "kind": kind,
                "sd": g("School District Name"),
                "psd": g("PSD Code"),
                "muni_eit": float(g("Municipal Resident EIT (percent)") or 0),
                "muni_nr": float(g("Municipal Nonresident EIT (percent)") or 0),
                "sd_eit": float(g("School District EIT (percent)") or 0),
                "pit": float(g("School District PIT (percent)") or 0),
                "total": float(g("Total Resident Income Tax (percent)") or 0),
                "muni_lst": float(g("Municipal LST (dollars)") or 0),
                "sd_lst": float(g("School District LST (dollars)") or 0),
                "lst": float(g("Total LST (dollars)") or 0),
                "muni_lst_lie": float(g("Municipal LST LIE (dollars)") or 0),
                "sd_lst_lie": float(g("School District LST LIE (dollars)") or 0),
            }
        )
    return munis


def cousub_to_muni(ctx, munis):
    """{Census county subdivision GEOID: municipality ID}."""
    by_county = {norm(n): g[2:] for g, n in ctx.county_names(STATE).items()}
    exact, loose, statewide = {}, defaultdict(set), defaultdict(set)
    for mid, rows in munis.items():
        r = rows[0]
        c = by_county[norm(r["county"])]
        exact[(c, r["name"], r["kind"])] = mid
        loose[(c, r["name"])].add(mid)
        statewide[(r["name"], r["kind"])].add(mid)
    # PA's register county codes are alphabetical (01 Adams ... 67 York), not FIPS.
    reg_county = {mid[:2]: by_county[norm(rows[0]["county"])] for mid, rows in munis.items()}
    out, missing = {}, []
    for g, n in ctx.cousub_names(STATE).items():
        if "not defined" in n:
            continue
        if g in ALIASES:
            cc, name, kind = ALIASES[g]
            out[g] = exact[(reg_county[cc], norm(name), kind)]
            continue
        words = n.split()
        kind = CENSUS_KINDS.get(words[-1])
        name = norm(" ".join(words[:-1]))
        c = g[2:5]
        if kind and (c, name, kind) in exact:
            out[g] = exact[(c, name, kind)]
        elif kind is None and len(loose[(c, name)]) == 1:
            out[g] = next(iter(loose[(c, name)]))
        elif kind and len(statewide[(name, kind)]) == 1:
            out[g] = next(iter(statewide[(name, kind)]))  # the part of a borough in a second county
        else:
            missing.append((g, n))
    return out, missing


def most_residents(ctx, z, c2m):
    """The register municipality most of z's estimated residents live in. Where nobody is
    estimated to live, the one covering the most of z's land (the next one when that
    municipality isn't in the register)."""
    parts, rest = resident_estimate(ctx, STATE, z)
    people = defaultdict(float)
    for (sub, _), n in parts.items():
        if sub in c2m:
            people[c2m[sub]] += n
    for sub, n in rest.items():
        if sub in c2m:
            people[c2m[sub]] += n
    people = {m: n for m, n in people.items() if n > 0}
    if people:
        return max(people, key=people.get)
    return next((c2m[a.geoid] for a in ctx.cousubs(z) if a.geoid in c2m), None)


def income(ctx):
    munis = register()
    c2m, missing = cousub_to_muni(ctx, munis)
    sd_at = ctx.join_points(STATE, UNSD, ["GEOID", "NAME"])

    jurisdictions = {
        "PA-philadelphia-wage": {
            "name": "Philadelphia wage tax",
            "state": STATE,
            "level": "city",
            "base": "wages",
            "rate": round(PHILLY_RATE, 6),
            "source": "phila-wage-tax",
            "note": "Resident rate 3.74% through June 30, 2026 and 3.735% from July 1, 2026; 3.7375% is the calendar-year blend. Non-residents who work in the city pay 3.43% and 3.425%, blended to 3.4275%.",
            "situs": "both",
            "nonresidentRate": round(PHILLY_NR_RATE, 6),
            "creditGroup": "PA-eit",
        }
    }
    assign = {}
    unmatched = []
    muni_of = {}
    for z in ctx.zctas(STATE):
        if ctx.county(z).geoid != PHILADELPHIA:
            muni_of[z] = most_residents(ctx, z, c2m)

    # For a municipality split between school districts, the row whose district the ZCTA's point
    # falls in. A point outside all of the municipality's districts (it sits in a neighbouring
    # municipality) takes the district most of the municipality's other ZCTAs got, else the first row.
    def sd_row(name, rows):
        key = _sd_key(name)
        score, row = max(((difflib.SequenceMatcher(None, _sd_key(r["sd"]), key).ratio(), r) for r in rows), key=lambda t: t[0])
        return row if score >= 0.8 else None

    def matched_row(z, rows):
        return sd_row(sd_at[z]["NAME"], rows) if z in sd_at else None

    votes = defaultdict(lambda: defaultdict(int))
    fallback = []
    for z, mid in muni_of.items():
        if mid and len(munis[mid]) > 1:
            if r := matched_row(z, munis[mid]):
                votes[mid][r["psd"]] += 1
            else:
                fallback.append(z)
    # When the point is outside all of the municipality's districts, take the one of them that
    # covers the most of the ZCTA (the ZCTA outline overlaid on the TIGER districts).
    overlap = sd_overlap(fallback)

    def overlap_row(z, rows):
        for name, _ in sorted(overlap.get(z, {}).items(), key=lambda kv: -kv[1]):
            if r := sd_row(name, rows):
                return r
        return None

    for z in ctx.zctas(STATE):
        if ctx.county(z).geoid == PHILADELPHIA:
            assign[z] = ["PA-philadelphia-wage"]
            continue
        mid = muni_of[z]
        if mid is None:
            unmatched.append(z)
            continue
        rows = munis[mid]
        row = rows[0]
        if len(rows) > 1:
            row = matched_row(z, rows) or overlap_row(z, rows)
            if row is None:
                best = max(votes[mid].items(), key=lambda kv: kv[1])[0] if votes[mid] else rows[0]["psd"]
                row = next(r for r in rows if r["psd"] == best)
        ids = []
        if row["total"] > 0:
            jid = f"PA-eit-{row['psd']}"
            ids.append(jid)
            jurisdictions[jid] = {
                "name": f"{_title(row['muni'])} / {_title(row['sd'].replace('S D', 'SD'))} earned income tax",
                "state": STATE,
                "level": "municipal",
                "base": "wages",
                "rate": round(row["total"] / 100, 6),
                "source": "pa-dced-eit-register-2026",
                "note": f"Resident EIT: municipality {row['muni_eit']:g}% + school district {row['sd_eit']:g}%"
                + (f" + school district PIT {row['pit']:g}%" if row["pit"] else "")
                + f" (PSD {row['psd']}). Non-resident EIT {row['muni_nr']:g}%.",
                # Act 32: residents pay their resident rate, people working here the municipal
                # non-resident rate, and the employer withholds the higher; the credit group
                # makes the total the higher of the two.
                "situs": "both",
                "nonresidentRate": round(row["muni_nr"] / 100, 6),
                "creditGroup": "PA-eit",
            }
        if row["lst"] > 0:
            lie = row["muni_lst_lie"] if row["muni_lst"] >= row["sd_lst"] else row["sd_lst_lie"]
            if not lie and row["lst"] > 10:
                lie = 12000  # Act 7 of 2007: required exemption when the LST is over $10
            amt = row["lst"]
            jid = f"PA-lst-{amt:g}" + (f"-{lie:g}" if lie else "")
            ids.append(jid)
            j = {
                "name": f"Local services tax (${amt:g} a year)",
                "state": STATE,
                "level": "municipal",
                "base": "wages",
                "flat": {s: amt for s in ("single", "mfj", "hoh")},
                "source": "pa-dced-eit-register-2026",
                "note": "Levied where you work; flat dollars per year, withheld per pay period.",
                "situs": "work",
            }
            if lie:
                j["minBase"] = {s: lie for s in ("single", "mfj", "hoh")}
            jurisdictions[jid] = j
        if ids:
            assign[z] = ids
    # Callimont and South New Castle boroughs (2020 Census) aren't in the 2026 register. Neither
    # holds most of any ZCTA's residents, and their residents simply don't count toward a pick.
    missing = [m for m in missing if m[0] not in {"4211110808", "4207372376"}]
    if missing or unmatched:
        print(f"PA: {len(missing)} county subdivisions not in the register: {missing[:10]}")
        print(f"PA: {len(unmatched)} ZCTAs without a matched municipality: {unmatched[:10]}")
    return jurisdictions, assign
