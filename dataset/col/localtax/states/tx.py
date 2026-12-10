"""Texas: state 6.25% plus city, county, transit (MTA/CTD) and special purpose district taxes,
with all local taxes together capped at 2% (8.25% combined).

The Comptroller's city rate workbook (sheet "Oct26") has one row per city or unincorporated
community and county, listing every local tax that applies there and the total. It is the
source for:
  - incorporated places: the city's row for the ZCTA's main county (the plain city row, not
    the "City/SPD" combined-area rows that cover only part of a city);
  - unincorporated ZCTAs whose largest Census place is a CDP that the workbook lists as an
    unincorporated community in the same county: that community's row, which places the
    ESDs and transit authorities that serve it.
Other unincorporated ZCTAs get the county tax (county page: 0.5% unless footnoted 1% or
1.5%) plus the SPDs the SPD page marks "Countywide", raised to the rate most of the county's
unincorporated workbook rows carry when at least two rows share it (ties go to the lower
rate). Those rows are the named communities plus unnamed rows that include an emergency
services district, a county assistance district or a transit authority, which tend to serve
unincorporated land broadly. Unnamed rows made only of municipal development, library, fire
control, management, improvement or hospital districts are left out, since those serve one
town or development (e.g. Denton's Lewisville Fire Control District, Collin's Gunter and
Josephine MDDs, Shelby's Timpson Library District). All of this is capped at 2% local.
SPDs that cover only part of a county can't be placed without boundaries, so a rural ZCTA
can be off by up to 2 points either way. TotalTax is used as published; on a few rows
(Sandy Point, Waller-Harris ESD 200 in Harris, unnamed rows in Cass, Ellis, Smith and
Winkler) it doesn't equal the sum of the listed pieces.
Food for home consumption is exempt (Tax Code 151.314).
"""

from __future__ import annotations

import re
from collections import Counter, defaultdict

from ctx import TAX, norm, xlsx_rows

STATE = "TX"
STATE_RATE = 6.25
CAP = 8.25

SOURCES = {
    "tx-cpa-city-rates": {
        "name": "Texas Comptroller, local sales and use tax rates by city (city-rates.xlsx, Oct 2026)",
        "url": "https://comptroller.texas.gov/taxes/sales/docs/city-rates.xlsx",
    },
    "tx-cpa-county": {
        "name": "Texas Comptroller, county sales and use tax",
        "url": "https://comptroller.texas.gov/taxes/sales/county.php",
    },
    "tx-cpa-spd": {
        "name": "Texas Comptroller, special purpose district sales and use tax",
        "url": "https://comptroller.texas.gov/taxes/sales/spd.php",
    },
}

NOTES = [
    "Texas adds city, county, transit and special district taxes to the 6.25% state rate, up to 8.25% in all. Most cities are at 8.25%.",
    "Outside city limits, a ZIP gets the rate of the unincorporated community it contains when the Comptroller lists one, else the rate most of the county's unincorporated areas pay when the Comptroller's list shows a clear pattern, and otherwise the county-wide rate.",
    "Emergency services and other districts that cover only part of a county can't be placed exactly, so some rural ZIPs may be off by up to 2 points.",
    "Groceries are exempt.",
]


def _s(v) -> str:
    return "" if v is None else str(v).strip()


SPD_COLS = ("SPDName", "SPD2Name", "SPD3Name")
TRANSIT_COLS = ("TransitName", "Transit2Name")
# Districts that serve unincorporated county land broadly: emergency services districts,
# county assistance districts and transit authorities. Municipal development, library,
# fire control, management, improvement and hospital districts usually serve one town or
# development, so an unnamed workbook row made only of those says nothing about the rest
# of the county.
BROAD = re.compile(r"\bESD\b|\bAs+t\b|\bAst\b")


def _workbook():
    """[(name, is_city, county, total %, broad)] from the city rate workbook. broad is True
    when the row includes an ESD, a county assistance district or a transit authority."""
    rows = xlsx_rows(TAX / "TX_city-rates.xlsx")
    head = [_s(h) for h in rows[0]]
    i = {h: n for n, h in enumerate(head)}

    def named(r, cols):
        return [_s(r[i[c]]) for c in cols if _s(r[i[c]]).lower() not in ("", "n/a")]

    out = []
    for r in rows[1:]:
        total = r[i["TotalTax"]]
        if not isinstance(total, (int, float)):
            continue
        name = _s(r[i["CityName"]])
        if name in ("Error Tax", "Unspecified"):  # placeholder rows
            continue
        if name.lower() == "n/a":  # an unnamed unincorporated area inside a set of SPDs
            name = ""
        is_city = _s(r[i["CityNumber"]]).startswith("2")
        broad = bool(named(r, TRANSIT_COLS)) or any(BROAD.search(d) for d in named(r, SPD_COLS))
        out.append((name, is_city, _s(r[i["CountyName"]]), round(total * 100, 4), broad))
    return out


def _cells(html: str, table_start: str) -> list[list[str]]:
    i = html.find(table_start)
    j = html.find("</table>", i)
    out = []
    for tr in re.findall(r"<tr>(.*?)</tr>", html[i:j], re.S):
        cells = re.findall(r"<t[hd][^>]*>(.*?)</t[hd]>", tr, re.S)
        out.append([re.sub(r"<[^>]+>", "", c).replace("&diams;", "").strip() for c in cells])
    return out


def _county_rates() -> dict[str, float]:
    """{norm(county): county rate %} for the 125 counties with a county tax."""
    html = (TAX / "TX_county-rates.html").read_text(encoding="utf-8", errors="replace")
    out = {}
    for c in _cells(html, "<table"):
        if len(c) != 3 or not c[1].isdigit():
            continue
        # The name cell carries footnote marks: "*" is 1.5%, 4 and 5 are 1% (page footnotes).
        m = re.match(r"^(.*?)\s*(\*)?\s*([1-5])?\s*$", c[0])
        name, star, foot = m.group(1), m.group(2), m.group(3)
        out[norm(name)] = 1.5 if star else 1.0 if foot in ("4", "5") else 0.5
    return out


def _countywide_spds() -> dict[str, float]:
    """{norm(county): sum of SPD rates %} for SPDs whose boundary type is Countywide."""
    html = (TAX / "TX_spd-rates.html").read_text(encoding="utf-8", errors="replace")
    out = defaultdict(float)
    for c in _cells(html, 'id="spdTable"'):
        if len(c) == 6 and c[5] == "Countywide":
            out[norm(c[0])] += float(c[3]) * 100
    return out


def _mode(values: list[float]) -> float:
    """Most common value, the lower one on a tie."""
    return sorted(Counter(values).items(), key=lambda kv: (-kv[1], kv[0]))[0][0]


def _common(values: list[float]) -> float | None:
    """The most common value (the lower one on a tie), if at least two rows carry it."""
    if not values:
        return None
    value = _mode(values)
    return value if values.count(value) >= 2 else None


def sales(ctx):
    county_fips = ctx.county_by_name(STATE)
    county_rate = _county_rates()
    spd = _countywide_spds()
    for k in list(county_rate) + list(spd):
        if k not in county_fips:
            raise ValueError(f"TX: county {k!r} from the Comptroller pages doesn't match a Census county")

    cities = defaultdict(dict)                          # norm(city) -> {county FIPS: total}
    communities = defaultdict(lambda: defaultdict(list))  # norm(community) -> {county FIPS: [totals]}
    unincorporated = defaultdict(list)                  # county FIPS -> every unincorporated row's total
    for name, is_city, county, total, broad in _workbook():
        if "/" in name:  # combined areas: part of a city inside an SPD
            continue
        cf = county_fips.get(norm(county))
        if cf is None:
            raise ValueError(f"TX: workbook county {county!r} doesn't match")
        if is_city:
            cities[norm(name)][cf] = total
            continue
        if name:
            communities[norm(name)][cf].append(total)
            unincorporated[cf].append(total)
        elif broad:
            unincorporated[cf].append(total)

    # Unincorporated default per county: the county tax plus countywide SPDs, raised to the
    # rate most of the county's unincorporated rows carry (named communities, plus unnamed
    # rows that include an ESD, county assistance district or transit authority) when at
    # least two rows share it. A lone row isn't evidence about the whole county.
    county_default = {}
    for k, cf in county_fips.items():
        base = min(CAP, STATE_RATE + county_rate.get(k, 0) + spd.get(k, 0))
        county_default[cf] = max(base, _common(unincorporated[cf]) or 0)

    # Incorporated places: match each to its workbook row (city tax or not).
    places = ctx.place_names(STATE)
    place_rate = {}
    unmatched = []
    for g, n in places.items():
        k = norm(n)
        if k in cities:
            place_rate[g] = cities[k]
        elif k in communities:  # a city with no city tax is listed without a city number
            place_rate[g] = {cf: _mode(v) for cf, v in communities[k].items()}
        else:  # no city tax and not listed: the county's unincorporated rate
            unmatched.append(n)
    if len(unmatched) > 0.03 * len(places):
        raise ValueError(f"TX: {len(unmatched)} incorporated places not in the workbook, e.g. {unmatched[:20]}")
    _sales_unmatched_places[:] = unmatched

    out = {}
    how = Counter()
    for z in ctx.zctas(STATE):
        cf = ctx.county(z).geoid
        p = ctx.place(z)
        if p and cf in place_rate.get(p.geoid, {}):
            out[z] = (place_rate[p.geoid][cf], 0.0)
            how["city"] += 1
            continue
        if p and p.geoid in place_rate:  # the place's row is for another of its counties
            out[z] = (max(place_rate[p.geoid].values()), 0.0)
            how["city, other county"] += 1
            continue
        # Unincorporated: the largest CDP, if the workbook lists it as a community in this county.
        cdp = next((a for a in ctx.places(z) if not a.incorporated), None)
        if not p and cdp and communities.get(norm(cdp.name), {}).get(cf):
            out[z] = (_mode(communities[norm(cdp.name)][cf]), 0.0)
            how["community"] += 1
            continue
        out[z] = (county_default[cf], 0.0)
        how["county"] += 1
    _sales_how.clear()
    _sales_how.update(how)
    return out


# Diagnostics for whoever runs this by hand.
_sales_unmatched_places: list[str] = []
_sales_how: Counter = Counter()
