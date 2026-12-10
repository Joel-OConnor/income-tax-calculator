"""
Shared geography and file helpers for the per-state sales tax and local income tax modules.

Every ZIP in the map is a 2020 Census ZCTA. A ZCTA belongs to the state of its main county
(the county sharing the most land with it). Jurisdictions are matched to ZCTAs one of three ways:

  - by county: the ZCTA's main county (`ctx.county(z)`)
  - by place or county subdivision: the one holding at least half the ZCTA's people
    (`ctx.place(z)`, `ctx.cousub(z)`); otherwise the ZCTA is treated as outside them
  - by point: the ZCTA's interior point inside a polygon from a shapefile (`ctx.join_points`)

A city or town counts when it covers most of the ZCTA's land, or covers at least a fifth of it
and holds most of its people. People per part are estimated without block data: the place's ACS
population spread evenly over its land, divided by the ZCTA's ACS population (capped at 1).
Written up in dataset/col/README.md.
"""

from __future__ import annotations

import csv
import functools
import json
import re
import subprocess
import unicodedata
import zipfile
from collections import defaultdict
from dataclasses import dataclass
from pathlib import Path

COL = Path(__file__).resolve().parent.parent
RAW = COL / "raw"
TAX = RAW / "tax"
GEO = RAW / "geo"
WORK = COL / "localtax" / ".work"  # scratch for unzipped shapefiles and joins (gitignored)
REPO = COL.parent.parent

STATE_FIPS = {
    "01": "AL", "02": "AK", "04": "AZ", "05": "AR", "06": "CA", "08": "CO", "09": "CT", "10": "DE",
    "11": "DC", "12": "FL", "13": "GA", "15": "HI", "16": "ID", "17": "IL", "18": "IN", "19": "IA",
    "20": "KS", "21": "KY", "22": "LA", "23": "ME", "24": "MD", "25": "MA", "26": "MI", "27": "MN",
    "28": "MS", "29": "MO", "30": "MT", "31": "NE", "32": "NV", "33": "NH", "34": "NJ", "35": "NM",
    "36": "NY", "37": "NC", "38": "ND", "39": "OH", "40": "OK", "41": "OR", "42": "PA", "44": "RI",
    "45": "SC", "46": "SD", "47": "TN", "48": "TX", "49": "UT", "50": "VT", "51": "VA", "53": "WA",
    "54": "WV", "55": "WI", "56": "WY",
}
FIPS_OF = {v: k for k, v in STATE_FIPS.items()}

# Below this share of a ZCTA's land, a place or county subdivision doesn't decide its taxes.
MAJORITY = 0.5
# Below this share of a ZCTA's land, the people estimate isn't trusted (see Area.weight).
MIN_LAND = 0.2


@dataclass(frozen=True)
class Area:
    geoid: str
    name: str  # Census NAMELSAD, e.g. "Anniston city", "Foo CDP", "Bay Minette CCD"
    classfp: str
    share: float  # share of the ZCTA's land inside this area
    people: float = -1.0  # estimated share of the ZCTA's people inside this area; -1 when unknown

    @property
    def weight(self) -> float:
        """The share that decides majority. Land share, except that an area covering at least
        MIN_LAND of the ZCTA's land counts by its estimated people when that is higher: a city
        can hold most of a ZIP's people on less than half its land. The people estimate spreads
        the area's population evenly over its land, which overstates thin slivers, hence the floor."""
        if self.share < MIN_LAND or self.people < 0:
            return self.share
        return max(self.share, self.people)

    @property
    def incorporated(self) -> bool:
        """Incorporated places have class codes starting with C. CDPs are U1/U2."""
        return self.classfp.startswith("C")

    @property
    def short(self) -> str:
        return short_name(self.name)


def short_name(namelsad: str) -> str:
    """'Boise City city' -> 'Boise City', 'Lower Merion township' -> 'Lower Merion'."""
    words = namelsad.split()
    while len(words) > 1 and (words[-1].islower() or words[-1].startswith("(") or words[-1] == "CDP"):
        words.pop()
    return " ".join(words)


def norm(name: str) -> str:
    """Loose key for matching names across files: lowercase ASCII letters and digits only,
    'saint' spelled 'st', common suffixes dropped."""
    s = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode().lower()
    s = s.replace("&", " and ")
    s = re.sub(r"\bsaint\b", "st", s)
    s = re.sub(r"\bste\b", "st", s)
    s = re.sub(r"\bmount\b", "mt", s)
    s = re.sub(r"\bfort\b", "ft", s)
    s = re.sub(
        r"\b(city|town|township|village|borough|cdp|municipality|charter|plantation|"
        r"unified government|consolidated government|metropolitan government|metro government|"
        r"urban county|county|parish|balance|of)\b",
        " ",
        s,
    )
    return re.sub(r"[^a-z0-9]", "", s)


@functools.lru_cache(maxsize=1)
def acs_population() -> dict[str, int]:
    """{ACS GEO_ID: population} for ZCTAs (860Z200US), places (1600000US) and county subdivisions (0600000US)."""
    out = {}
    path = GEO / "acsdt5y2024-b01003.dat"
    if not path.exists():
        return out
    with open(path) as f:
        next(f)
        for line in f:
            geo, est, _ = line.split("|", 2)
            if geo.startswith(("860Z200US", "1600000US", "0600000US")):
                out[geo] = max(0, int(est))
    return out


ACS_PREFIX = {"PLACE": "1600000US", "COUSUB": "0600000US"}


def _relationship(path: Path, kind: str):
    """{zcta: [Area,...]} from a Census 2020 ZCTA relationship file, plus each ZCTA's total land."""
    parts: dict[str, list[tuple[str, str, str, int, int]]] = defaultdict(list)
    land: dict[str, int] = {}
    pop = acs_population() if kind in ACS_PREFIX else {}
    with open(path, encoding="utf-8-sig") as f:
        head = f.readline().rstrip("\n").split("|")
        i = {h: n for n, h in enumerate(head)}
        for line in f:
            p = line.rstrip("\n").split("|")
            z = p[i["GEOID_ZCTA5_20"]]
            g = p[i[f"GEOID_{kind}_20"]]
            if not z:
                continue
            land[z] = int(p[i["AREALAND_ZCTA5_20"]] or 0)
            if not g:
                continue
            parts[z].append(
                (g, p[i[f"NAMELSAD_{kind}_20"]], p[i[f"CLASSFP_{kind}_20"]], int(p[i["AREALAND_PART"]] or 0),
                 int(p[i[f"AREALAND_{kind}_20"]] or 0))
            )
    out = {}
    for z, rows in parts.items():
        total = land.get(z) or sum(r[3] for r in rows) or 1
        zpop = pop.get(f"860Z200US{z}", 0)
        areas = []
        for g, name, classfp, part, whole in rows:
            people = -1.0
            if pop and zpop > 0 and whole > 0 and f"{ACS_PREFIX[kind]}{g}" in pop:
                people = min(1.0, pop[f"{ACS_PREFIX[kind]}{g}"] * part / whole / zpop)
            areas.append(Area(g, name, classfp, part / total, people))
        out[z] = sorted(areas, key=lambda a: -a.weight)
    return out


class Ctx:
    """Geography for one run. Cheap to share across states: files load once, lazily."""

    @functools.cached_property
    def points(self) -> dict[str, tuple[float, float]]:
        out = {}
        with open(COL / "generated" / "zip-points.csv") as f:
            for row in csv.DictReader(f):
                out[row["zcta"]] = (float(row["lon"]), float(row["lat"]))
        return out

    @functools.cached_property
    def _counties(self):
        return _relationship(RAW / "tab20_zcta520_county20_natl.txt", "COUNTY")

    @functools.cached_property
    def _places(self):
        return _relationship(RAW / "tab20_zcta520_place20_natl.txt", "PLACE")

    @functools.cached_property
    def _cousubs(self):
        return _relationship(GEO / "tab20_zcta520_cousub20_natl.txt", "COUSUB")

    @functools.cached_property
    def state_of(self) -> dict[str, str]:
        """Postal code of each mapped ZCTA's main county."""
        out = {}
        for z in self.points:
            areas = self._counties.get(z)
            if areas and areas[0].geoid[:2] in STATE_FIPS:
                out[z] = STATE_FIPS[areas[0].geoid[:2]]
        return out

    def zctas(self, state: str) -> list[str]:
        return sorted(z for z, s in self.state_of.items() if s == state)

    def point(self, z: str) -> tuple[float, float]:
        return self.points[z]

    def county(self, z: str) -> Area:
        """The main county (most shared land). Always present."""
        return self._counties[z][0]

    def counties(self, z: str) -> list[Area]:
        return self._counties.get(z, [])

    def place(self, z: str, incorporated_only: bool = True) -> Area | None:
        """The place holding at least half the ZCTA's people (land where people are unknown), or None."""
        for a in self._places.get(z, []):
            if incorporated_only and not a.incorporated:
                continue
            return a if a.weight >= MAJORITY else None
        return None

    def places(self, z: str) -> list[Area]:
        return self._places.get(z, [])

    def cousub(self, z: str) -> Area | None:
        """The county subdivision (town, township, MCD) holding at least half the ZCTA's people."""
        areas = self._cousubs.get(z, [])
        return areas[0] if areas and areas[0].weight >= MAJORITY else None

    def cousubs(self, z: str) -> list[Area]:
        return self._cousubs.get(z, [])

    # ---- Name tables for matching rate files to Census codes ----

    def _names(self, table, state: str) -> dict[str, str]:
        fips = FIPS_OF[state]
        out = {}
        for areas in table.values():
            for a in areas:
                if a.geoid.startswith(fips):
                    out[a.geoid] = a.name
        return out

    def county_names(self, state: str) -> dict[str, str]:
        """{county FIPS: 'Cook County'} for the state, from the relationship file."""
        return self._names(self._counties, state)

    def place_names(self, state: str, incorporated_only: bool = True) -> dict[str, str]:
        fips = FIPS_OF[state]
        out = {}
        for areas in self._places.values():
            for a in areas:
                if a.geoid.startswith(fips) and (a.incorporated or not incorporated_only):
                    out[a.geoid] = a.name
        return out

    def cousub_names(self, state: str) -> dict[str, str]:
        return self._names(self._cousubs, state)

    def county_by_name(self, state: str) -> dict[str, str]:
        """{norm(name): county FIPS}."""
        return {norm(n): g for g, n in self.county_names(state).items()}

    # ---- Point-in-polygon ----

    def join_points(self, state: str, shapes: Path, fields: list[str], layer_filter: str | None = None) -> dict[str, dict]:
        """Attributes of the polygon each of the state's ZCTA interior points falls in.

        `shapes` is a zipped shapefile (any projection with a .prj) or a .shp/.geojson path.
        ZCTAs whose point falls in no polygon are left out of the result.
        """
        WORK.mkdir(parents=True, exist_ok=True)
        key = re.sub(r"[^A-Za-z0-9]", "_", f"{state}_{shapes.name}_{'_'.join(fields)}_{layer_filter or ''}")
        out_csv = WORK / f"join_{key}.csv"
        if not out_csv.exists():
            src = shapes
            if shapes.suffix == ".zip":
                dest = WORK / shapes.stem
                if not dest.exists():
                    with zipfile.ZipFile(shapes) as zf:
                        zf.extractall(dest)
                found = sorted(dest.rglob("*.shp"))
                if not found:
                    raise FileNotFoundError(f"no .shp inside {shapes}")
                src = found[0]
            pts = WORK / f"points_{state}.csv"
            with open(pts, "w", newline="") as f:
                w = csv.writer(f)
                w.writerow(["zcta", "lon", "lat"])
                for z in self.zctas(state):
                    lon, lat = self.points[z]
                    w.writerow([z, lon, lat])
            cmd = [
                "npx", "--no-install", "-w", "dataset", "mapshaper",
                "-i", str(src), "name=shapes",
                *(["-filter", layer_filter] if layer_filter else []),
                "-proj", "wgs84",
                "-i", str(pts), "name=pts", "string-fields=zcta",
                "-points", "x=lon", "y=lat",
                "-proj", "init=wgs84", "wgs84",
                "-join", "shapes", f"fields={','.join(fields)}",
                "-o", str(out_csv),
            ]
            subprocess.run(cmd, cwd=REPO, check=True, capture_output=True, text=True)
        out = {}
        with open(out_csv) as f:
            for row in csv.DictReader(f):
                if any(row.get(k) for k in fields):
                    out[row["zcta"]] = {k: row.get(k, "") for k in fields}
        return out


# ---- File readers ----


def pdf_text(path: Path, layout: bool = True) -> str:
    args = ["pdftotext", *(["-layout"] if layout else []), str(path), "-"]
    return subprocess.run(args, check=True, capture_output=True, text=True).stdout


def xlsx_rows(path: Path, sheet: str | int | None = None) -> list[list]:
    import openpyxl

    wb = openpyxl.load_workbook(path, read_only=True, data_only=True)
    ws = wb.worksheets[sheet] if isinstance(sheet, int) else (wb[sheet] if sheet else wb.worksheets[0])
    return [list(r) for r in ws.iter_rows(values_only=True)]


def xlsx_sheets(path: Path) -> list[str]:
    import openpyxl

    return openpyxl.load_workbook(path, read_only=True).sheetnames


def xls_rows(path: Path, sheet: int = 0) -> list[list]:
    import xlrd

    book = xlrd.open_workbook(str(path))
    ws = book.sheet_by_index(sheet)
    return [ws.row_values(i) for i in range(ws.nrows)]


def csv_rows(path: Path, encoding: str = "utf-8-sig", **kw) -> list[list[str]]:
    with open(path, encoding=encoding, newline="") as f:
        return list(csv.reader(f, **kw))


def sst_rates(path: Path, on: str = "20261001") -> list[dict]:
    """Rows of a Streamlined Sales Tax rate file in effect on `on` (CCYYMMDD).

    Columns (SST Technology Guide ch. 5): state FIPS, jurisdiction type (45 state, 00 county,
    01 city, 02 town, 03 village, 04 borough, 05 township, 10 school district, 63/69 special),
    jurisdiction FIPS, general rate intrastate, interstate, food/drug intrastate, interstate,
    begin date, end date. Rates are decimals.
    """
    if path.suffix == ".zip":
        with zipfile.ZipFile(path) as zf:
            name = next(n for n in zf.namelist() if n.lower().endswith((".csv", ".txt")))
            text = zf.read(name).decode("utf-8-sig", "replace")
    else:
        text = path.read_text(encoding="utf-8-sig", errors="replace")
    out = []
    for row in csv.reader(text.splitlines()):
        if len(row) < 9 or not row[0].strip().isdigit():
            continue
        begin, end = row[7].strip(), row[8].strip()
        if not (begin <= on <= end):
            continue
        out.append(
            {
                "state": row[0].strip(),
                "type": row[1].strip(),
                "code": row[2].strip(),
                "general": float(row[3] or 0),
                "food": float(row[5] or 0),
                "begin": begin,
                "end": end,
            }
        )
    return out


def write_json(path: Path, data) -> None:
    path.write_text(json.dumps(data, indent=1, sort_keys=True) + "\n")
