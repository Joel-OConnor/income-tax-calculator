"""Ohio.

Sales: the Streamlined Sales Tax rate file for 2026 Q4 (supplied by Ohio) gives the 5.75% state
rate, a permissive rate for each county (type 00, keyed by county FIPS) and transit authority
rates (type 63). A transit code is the county's UST number (Ohio's alphabetical county order,
which for Ohio equals FIPS order: UST n = FIPS 2n-1) times 1000; XX000 covers the whole county.
The partial-county transit areas are applied by place: COTA in the Delaware County parts of
Columbus, Dublin and Westerville, the Fairfield County parts of Columbus and Reynoldsburg, the
Licking County part of Reynoldsburg and the Union County part of Dublin (codes 93000-98000,
all 1%), and TARTA in the Wood County part of Rossford (87100). Food for home consumption is
exempt from the state and all local sales taxes (ORC 5739.02(B)(2)).

Matching ZCTAs: a ZCTA takes the county, transit area and municipal tax most of its residents
pay, estimated from ACS 2024 population (`resident_by_rate` and `resident_estimate` in nd.py),
not the ones covering most of its land. Ohio city ZIPs reach far into townships (Findlay,
Zanesville, Newark, Lancaster and Elyria cover under half of their ZIPs' land but hold most of
their residents), so the land rule left those cities' income tax off. Where nobody is estimated
to live, the land rule decides.

Income: municipal income tax from ODT's Finder municipal rate table (rows in effect on
2026-10-01, keyed by the 5-digit Census place FIPS), on wages, for ZCTAs where most residents
live in the city or village. School district income tax from ODT's Finder SD rate table
(rows in effect on 2026-10-01) with the traditional / earned income flag from ODT's 'School
Districts With an Income Tax as of January 2026' list: traditional districts tax Ohio taxable
income (AGI less exemptions), earned-income districts tax earned income to the extent it is in
Ohio AGI (ORC 5748.01(E)(1)(b)), so 401(k) deferrals are left out, unlike the municipal tax on
Medicare wages. Districts are matched to TIGER 2025 unified school district polygons by name
(ODT abbreviations expanded), and each ZCTA takes the district its interior point falls in.
Duplicate district names are told apart by the ODT primary county.

The district has to fit the city picked from residents. When the point sits in a city or
exempted village district named for another city in the ZCTA (43209's point is in Bexley, but
most of its residents live in Columbus), the ZCTA takes the district named for the residents'
city instead (Columbus City SD, which has no income tax). Local districts are left alone, since
they often take in parts of neighbouring cities.
"""

import re
import struct
from collections import Counter, defaultdict

from ctx import GEO, TAX, WORK, csv_rows, norm, pdf_text, sst_rates
from states.nd import resident_by_rate

STATE = "OH"
ON = "20261001"

SOURCES = {
    "oh-sst-2026q4": {
        "name": "Streamlined Sales Tax Governing Board, Ohio rate file 2026 Q4 (OHR2026Q4SEP17)",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/OHR2026Q4SEP17.csv",
    },
    "oh-odt-muni": {
        "name": "Ohio Department of Taxation, The Finder, municipal income tax rate table",
        "url": "https://thefinder.tax.ohio.gov/api/file-downloads/content?target=%2Ffinder%2Fapi%2Fv1%2Ftax-rates%2Fdownloads%2FMuni%2FOHMuniRateTable.csv",
    },
    "oh-odt-sd": {
        "name": "Ohio Department of Taxation, The Finder, school district income tax rate table",
        "url": "https://thefinder.tax.ohio.gov/api/file-downloads/content?target=%2Ffinder%2Fapi%2Fv1%2Ftax-rates%2Fdownloads%2FSD%2FOHSDRateTable.csv",
    },
    "oh-odt-sdit-list": {
        "name": "Ohio Department of Taxation, School Districts With an Income Tax as of January 2026",
        "url": "https://dam.assets.ohio.gov/image/upload/tax.ohio.gov/tax_analysis/tax_data_series/school_district_data/sdit_list.pdf",
    },
    "acs-b01003": {
        "name": "U.S. Census Bureau, ACS 2024 5-year table B01003 (total population), used only to tell which county and city most of a ZIP's residents live in",
        "url": "https://www2.census.gov/programs-surveys/acs/summary_file/2024/table-based-SF/data/5YRData/acsdt5y2024-b01003.dat",
    },
    "census-tiger-unsd-oh": {
        "name": "U.S. Census Bureau, TIGER/Line 2025 unified school districts, Ohio",
        "url": "https://www2.census.gov/geo/tiger/TIGER2025/UNSD/tl_2025_39_unsd.zip",
    },
}

NOTES = [
    "Sales tax is 6.5% to 8% by county and transit district; groceries are exempt.",
    "Cities and villages tax wages where you live and work, from 0.5% to 3% (Columbus and Cleveland 2.5%); townships have no municipal income tax. A ZIP gets the city or village tax when most of its residents live inside it (estimated from Census population).",
    "214 school districts add their own income tax for residents, on Ohio taxable income or on earned income only (wages less 401(k) deferrals) depending on the district, matched to ZIPs by the district at each ZIP's center, or by the district of the city most residents live in when the center sits in a neighbouring city's district.",
    "When you work in a different city, its tax is charged and your home city is assumed to credit all of it, up to the home city's own rate. Each city sets its own credit and many give less or none, so the home city tax may be higher than shown. School district taxes are owed where you live only.",
    "The school district senior and joint filing credits are left out.",
]

STATE_RATE = 5.75
# (city, county) pairs in partial-county transit areas, per ODT's Q4 2026 rate table
COTA_PARTS = [
    ("Columbus city", "Delaware"), ("Dublin city", "Delaware"), ("Westerville city", "Delaware"),
    ("Columbus city", "Fairfield"), ("Reynoldsburg city", "Fairfield"), ("Reynoldsburg city", "Licking"),
    ("Dublin city", "Union"),
]
TARTA_PARTS = [("Rossford city", "Wood")]


def place_county_keys(ctx, pairs) -> set[tuple[str, str]]:
    """[(Census place name, county name)] -> {(place GEOID, county FIPS)}, matched by name."""
    places = {n: g for g, n in ctx.place_names(STATE).items()}
    counties = ctx.county_by_name(STATE)
    out = set()
    for p, c in pairs:
        if p not in places or norm(c) not in counties:
            raise ValueError(f"OH: can't find {p} / {c} County")
        out.add((places[p], counties[norm(c)]))
    return out


def ust_to_fips(ctx) -> dict[int, str]:
    """{UST county number: county FIPS}. ODT numbers counties alphabetically; check that this is
    FIPS order for Ohio by sorting the Census county names."""
    names = ctx.county_names(STATE)
    by_alpha = sorted(names, key=lambda g: names[g].replace(" County", "").lower())
    out = {n + 1: g for n, g in enumerate(by_alpha)}
    for n, g in out.items():
        if int(g[2:]) != 2 * n - 1:
            raise ValueError(f"OH: UST county {n} is {names[g]} ({g}), not FIPS order")
    if len(out) != 88:
        raise ValueError(f"OH: {len(out)} counties")
    return out


def sales(ctx):
    rows = sst_rates(TAX / "OH_SST_rates_2026Q4.csv", ON)
    state = [r for r in rows if r["type"] == "45"]
    if len(state) != 1 or abs(state[0]["general"] * 100 - STATE_RATE) > 1e-9:
        raise ValueError(f"OH: state row {state}")
    county = {f"39{r['code']}": r["general"] * 100 for r in rows if r["type"] == "00"}
    if len(county) != 88:
        raise ValueError(f"OH: {len(county)} county rows")
    ust = ust_to_fips(ctx)
    transit = defaultdict(float)  # county FIPS -> countywide transit rate
    cota = tarta = None
    for r in rows:
        if r["type"] != "63":
            continue
        n, rest = int(r["code"][:2]), r["code"][2:]
        if n in ust and rest == "000":
            transit[ust[n]] += r["general"] * 100
        elif r["code"] == "87100":
            tarta = r["general"] * 100
        elif n >= 93 and rest == "000":
            if cota is not None and cota != r["general"] * 100:
                raise ValueError("OH: COTA partial-area rates differ")
            cota = r["general"] * 100
        else:
            raise ValueError(f"OH: unexpected transit code {r}")
    cota_parts = place_county_keys(ctx, COTA_PARTS)
    tarta_parts = place_county_keys(ctx, TARTA_PARTS)
    def rate_of(c: str, place: str | None):
        rate = STATE_RATE + county[c] + transit.get(c, 0)
        if (place, c) in cota_parts:
            rate += cota
        elif (place, c) in tarta_parts:
            rate += tarta
        return (round(rate, 4), 0.0)

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        land = rate_of(ctx.county(z).geoid, p.geoid if p else None)
        out[z] = resident_by_rate(ctx, STATE, z, rate_of, land)
    return out


# ODT rows whose code and name both predate the 2020 Census place: the city of Washington
# (Fayette County) is 'Washington Court House city' in Census files.
MUNI_ALIASES = {"81214": "Washington Court House city"}


def active(rows, date=ON):
    return [r for r in rows if len(r) >= 5 and r[0].isdigit() and r[0] <= date <= r[1]]


def municipal(ctx):
    rows = active(csv_rows(TAX / "OH_muni_rates.csv"))
    places = ctx.place_names(STATE)
    by_name = defaultdict(list)
    for g, n in places.items():
        by_name[norm(n)].append(g)
    jurisdictions, by_place, missed = {}, {}, []
    seen = Counter(r[2] for r in rows)
    dup = [k for k, n in seen.items() if n > 1]
    if dup:
        raise ValueError(f"OH: muni FIPS with several active rows {dup[:5]}")
    for begin, end, fips, name, rate in (r[:5] for r in rows):
        rate = float(rate)
        if rate <= 0:
            continue
        g = f"39{fips}"
        if g not in places:
            # A few rows carry pre-2020 place codes; fall back to a unique name match.
            cands = by_name.get(norm(MUNI_ALIASES.get(fips, name)), [])
            if len(cands) != 1:
                missed.append((fips, name))
                continue
            g = cands[0]
        jid = f"OH-muni-{fips}"
        jurisdictions[jid] = {
            "name": f"{places[g]} income tax",
            "state": STATE,
            "level": "municipal",
            "base": "wages",
            "rate": rate,
            "source": "oh-odt-muni",
            "situs": "both",
            "creditGroup": "OH-muni",
        }
        by_place[g] = jid
    if missed:
        print(f"  OH muni: {len(missed)} rate rows not a 2020 Census incorporated place: {missed}")
    return jurisdictions, by_place


SD_TYPES = [
    (r"\bEVSD\b", "exempted village"),
    (r"\bLSD\b", "local"),
    (r"\bCSD\b", "city"),
]


def dbf_rows(path) -> list[dict]:
    """Records of a dBASE III table (the attribute half of a shapefile)."""
    data = path.read_bytes()
    n, head, size = struct.unpack("<IHH", data[4:12])
    fields, pos = [], 32
    while data[pos] != 0x0D:
        name = data[pos : pos + 11].split(b"\0")[0].decode()
        fields.append((name, data[pos + 16]))
        pos += 32
    out = []
    for i in range(n):
        rec = data[head + i * size : head + (i + 1) * size]
        if rec[:1] == b"*":
            continue
        row, off = {}, 1
        for name, length in fields:
            row[name] = rec[off : off + length].decode("utf-8", "replace").strip()
            off += length
        out.append(row)
    return out


def sd_key(name: str) -> str:
    s = name.lower()
    s = re.sub(r"\b(school district|community)\b", "", s)
    s = re.sub(r"\btwp\b", "township", s)
    s = re.sub(r"\bsaint\b", "st", s)
    s = s.replace("st.", "st")
    return re.sub(r"[^a-z0-9]", "", s)


def odt_sd_name(name: str) -> tuple[str, str | None]:
    """'MADISON LSD (BUTLER CO.) (TRADITIONAL)' -> ('Madison local', 'BUTLER')."""
    county = None
    m = re.search(r"\(([A-Z .]+) CO\.?\)", name)
    if m:
        county = m.group(1).strip()
    base = re.sub(r"\(.*?\)", "", name).strip()
    for pat, word in SD_TYPES:
        base = re.sub(pat, word, base)
    return base, county


def sdit_list() -> dict[str, tuple[float, bool]]:
    """{ODT SD number: (rate %, earned income base)} from the January 2026 list."""
    text = pdf_text(TAX / "OH_sdit_list.pdf")
    text = text[text.index("School Districts With an Income Tax as of January 2026") :]
    out = {}
    for line in text.splitlines():
        m = re.search(r"\b(\d{4})\s+(\d{5,6})\s+.*\s(\d\.\d\d)\s*%\s*(\(b\))?", line)
        if m:
            out[m.group(1)] = (float(m.group(3)), bool(m.group(4)))
    if len(out) != 214 or sum(e for _, e in out.values()) != 68:
        raise ValueError(f"OH: SDIT list parsed {len(out)} rows, {sum(e for _, e in out.values())} earned income")
    return out


def school(ctx):
    rows = [r for r in active(csv_rows(TAX / "OH_sd_rates.csv")) if float(r[5]) > 0]
    flags = sdit_list()
    if len(rows) != 214:
        raise ValueError(f"OH: {len(rows)} active SD rows, want 214")
    ust = ust_to_fips(ctx)
    joined = ctx.join_points(STATE, GEO / "tl_2025_39_unsd.zip", ["GEOID", "NAME"])
    tiger = dbf_rows(WORK / "tl_2025_39_unsd" / "tl_2025_39_unsd.dbf")
    tiger_names = {r["GEOID"]: r["NAME"] for r in tiger}
    by_key = defaultdict(list)
    for g, n in tiger_names.items():
        by_key[sd_key(n)].append(g)
    pts = {z: ctx.point(z) for z in ctx.zctas(STATE)}

    intpt = {r["GEOID"]: (float(r["INTPTLON"]), float(r["INTPTLAT"])) for r in tiger}
    county_center = {}
    for z, (lon, lat) in pts.items():
        county_center.setdefault(ctx.county(z).geoid, []).append((lon, lat))
    county_center = {c: (sum(p[0] for p in v) / len(v), sum(p[1] for p in v) / len(v)) for c, v in county_center.items()}

    def closest(cands, county):
        """Of several same-named districts, the one whose internal point is nearest the county."""
        cx, cy = county_center[county]
        return min(cands, key=lambda g: (intpt[g][0] - cx) ** 2 + (intpt[g][1] - cy) ** 2)

    jurisdictions, by_district, missed = {}, {}, []
    for r in rows:
        num, raw, rate = r[3], r[4], float(r[5])
        if num not in flags:
            raise ValueError(f"OH: SD {num} {raw} not in the ODT January 2026 list")
        list_rate, earned = flags[num]
        if abs(list_rate / 100 - rate) > 1e-9:
            print(f"  OH SD rate differs from January list: {num} {raw} table {rate} list {list_rate / 100}")
        csv_earned = "EARNED" in raw
        if csv_earned != earned:
            raise ValueError(f"OH: SD {num} {raw} base flag disagrees with the list")
        base, _ = odt_sd_name(raw)
        cands = by_key.get(sd_key(base), [])
        odt_county = ust[int(num[:2])]
        if len(cands) > 1:
            pick = closest(cands, odt_county)
            cands = [pick]
        if len(cands) != 1:
            missed.append((num, raw, base, [tiger_names[g] for g in cands]))
            continue
        g = cands[0]
        jid = f"OH-sd-{num}"
        nice = tiger_names[g]
        jurisdictions[jid] = {
            "name": f"{nice} income tax",
            "state": STATE,
            "level": "school",
            "base": "federalWages" if earned else "stateTaxableIncome",
            "rate": rate,
            "source": "oh-odt-sd",
            **({"note": "Earned income only (wages less 401(k) deferrals)"} if earned else {}),
        }
        if g in by_district:
            raise ValueError(f"OH: two SD rows match {nice}")
        by_district[g] = jid
    if missed:
        print("  OH SD rows with no polygon (no ZCTA center falls in the district, or name mismatch):")
        for m in missed:
            print(f"    {m}")
    return jurisdictions, by_district, joined, tiger_names


def city_district_town(name: str) -> str | None:
    """norm() of the city a city or exempted village district is named for, else None.
    'Bexley City School District' -> 'bexley'; local districts give None."""
    m = re.fullmatch(r"(.+?)\s+(?:Community\s+)?(?:City|Exempted Village)\s+School District", name)
    return norm(m.group(1)) if m else None


def income(ctx):
    muni, by_place = municipal(ctx)
    sd, by_district, joined, tiger_names = school(ctx)
    everything = {**muni, **sd}
    places = ctx.place_names(STATE)
    district_of_town = {}
    for g, n in tiger_names.items():
        if t := city_district_town(n):
            district_of_town.setdefault(t, []).append(g)
    def rate_of(_county: str, place: str | None):
        return by_place.get(place)

    def district(z: str, city: str | None) -> str | None:
        """The ZCTA's district: the one at its point, unless that is another city's district
        and the residents' city has a district of its own name."""
        d = joined.get(z, {}).get("GEOID")
        town = city_district_town(tiger_names.get(d, ""))
        if not (d and town and city):
            return d
        others = {norm(places[a.geoid]) for a in ctx.places(z) if a.incorporated and a.geoid != city}
        own = district_of_town.get(norm(places[city]), [])
        if town in others and town != norm(places[city]) and len(own) == 1:
            return own[0]
        return d

    assign = {}
    for z in ctx.zctas(STATE):
        ids = []
        p = ctx.place(z)
        m = resident_by_rate(ctx, STATE, z, rate_of, rate_of("", p.geoid if p else None))
        if m:
            ids.append(m)
        city = resident_by_rate(ctx, STATE, z, lambda _c, pl: pl, p.geoid if p else None)
        d = district(z, city)
        if d in by_district:
            ids.append(by_district[d])
        if ids:
            assign[z] = ids
    # Most villages cover too little of any ZCTA to decide its taxes; keep only those in use.
    used = {i for ids in assign.values() for i in ids}
    print(f"  OH: {len(used)} of {len(everything)} local income taxes cover a ZCTA")
    return {k: v for k, v in everything.items() if k in used}, assign
