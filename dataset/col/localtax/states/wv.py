"""West Virginia: 6% state sales tax plus a 1% municipal tax in 101 municipalities on 2026-10-01.

Sales: the SST rate file for 2027 Q1 keeps dated rows, so the rows in effect on 2026-10-01 are
taken (city rows keyed by place FIPS). The Tax Division's list of municipalities imposing sales
tax is the cross-check: every municipality on it with an effective date on or before 2026-10-01
must match a city row in the file. Food is exempt from state and municipal tax (food rate 0).

Income: several cities charge a flat weekly city service fee on everyone working in the city.
Only fees confirmed on the city's own page or document are included.
"""

import re
from datetime import date

from ctx import TAX, norm, pdf_text, sst_rates

STATE = "WV"
FILE = TAX / "WV_SST_rates_2027Q1.csv"
LIST_PDF = TAX / "WV_municipalities.pdf"
ON = date(2026, 10, 1)

SOURCES = {
    "wv-sst-2027q1": {
        "name": "West Virginia Tax Division, Streamlined Sales Tax rate file 2027 Q1 (WVR2027Q1SEP11), rows in effect on 2026-10-01",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/WVR2027Q1SEP11.csv",
    },
    "wv-municipalities": {
        "name": "West Virginia Tax Division, municipalities imposing sales and use taxes (issued 10/22/2026)",
        "url": "https://tax.wv.gov/Documents/SUT/MunicipalitiesImposingSalesAndUseTaxes.pdf",
    },
    "wv-charleston-fee": {
        "name": "City of Charleston, business startup (City Service Fee $3.00 per week)",
        "url": "https://www.charlestonwv.gov/government/business-startup",
    },
    "wv-huntington-fee": {
        "name": "City of Huntington, City Service Fee ($5.00 per week)",
        "url": "https://www.cityofhuntington.com/business/taxes-and-fees/city-service-fee/",
    },
    "wv-morgantown-fee": {
        "name": "City of Morgantown, Municipal Service Fee letter for new businesses ($3.00 per calendar week per employee)",
        "url": "https://morgantownwv.gov/DocumentCenter/View/5347/MSF-Letter-for-New-Business",
    },
    "wv-parkersburg-fee": {
        "name": "City of Parkersburg, understanding city fees (City Service User Fee $2.50 per week)",
        "url": "https://www.parkersburgwv.gov/departments/finance/fees.php",
    },
    "wv-weirton-fee": {
        "name": "City of Weirton, Municipal Service Fee Ordinance No. 2272 ($5.00 per calendar week, effective 30 days after the April 13, 2026 second reading)",
        "url": "https://www.cityofweirton.com/DocumentCenter/View/3819/Municipal-Service-Fee-Ordinance-No-2272-PDF",
    },
    "wv-wheeling-fee": {
        "name": "City of Wheeling, City Service Fee overview ($2.00 per week)",
        "url": "https://www.wheelingwv.gov/media/Finance/City%20Service%20Fee/City%20Service%20Fee%20-%20Overview.pdf",
    },
}

NOTES = [
    "Sales tax is 6%, or 7% where a municipality with the 1% municipal tax covers most of the ZIP's land. Most city ZIPs reach far into the countryside, so many show 6% (Wheeling and Parkersburg ZIPs among them). Groceries are exempt.",
    "Charleston, Huntington, Morgantown, Parkersburg, Weirton and Wheeling charge everyone working in the city a flat weekly service fee, shown for a full year of work. Weirton's fee rose from $2 to $5 a week on May 13, 2026, so 2026 shows a blend ($203) and later years will be $260.",
    "Fairmont's resident charge on the city utility bill and the fees of smaller towns are left out because the amounts aren't on a city page we could read.",
]

# Flat weekly fees, each read from the city's page or document cited in SOURCES (2026-12-01).
FEES = {
    "charleston": ("5414600", "Charleston city service fee", 3.00, "wv-charleston-fee"),
    "huntington": ("5439460", "Huntington city service fee", 5.00, "wv-huntington-fee"),
    "morgantown": ("5455756", "Morgantown municipal service fee", 3.00, "wv-morgantown-fee"),
    "parkersburg": ("5462140", "Parkersburg city service user fee", 2.50, "wv-parkersburg-fee"),
    "wheeling": ("5486452", "Wheeling city service fee", 2.00, "wv-wheeling-fee"),
    # Ordinance 2272 (read 2026-12-01): $2.00 per calendar week under Ordinance 1417, raised to
    # $5.00 effective the 30th day after the April 13, 2026 second reading, i.e. May 13, 2026.
    # Tax year 2026: 19 weeks at $2 (Jan 1 to May 12) and 33 weeks at $5.
    "weirton": ("5485156", "Weirton municipal service fee", (19, 2.00, 33, 5.00), "wv-weirton-fee"),
}

MONTHS = {m: i for i, m in enumerate(
    ["January", "February", "March", "April", "May", "June", "July", "August", "September",
     "October", "November", "December"], 1)}
ROW = re.compile(r"^\s*(\S.*?)\s{2,}(" + "|".join(MONTHS) + r")\s+(\d+),\s+(\d{4})\s+1%\s+7%")


def municipal_list() -> dict[str, date]:
    out = {}
    for line in pdf_text(LIST_PDF).splitlines():
        m = ROW.match(line)
        if m:
            out[m.group(1).strip()] = date(int(m.group(4)), MONTHS[m.group(2)], int(m.group(3)))
    return out


def sales(ctx):
    rows = sst_rates(FILE)
    state = next(r for r in rows if r["type"] == "45")
    city = {"54" + r["code"]: r for r in rows if r["type"] == "01"}
    places = ctx.place_names(STATE)
    missing = [g for g in city if g not in places]
    if missing:
        raise ValueError(f"WV city codes not incorporated places: {missing}")

    # Cross-check against the Tax Division's list.
    listed = municipal_list()
    if len(listed) != 107:
        raise ValueError(f"WV list parsed {len(listed)} rows, expected 107")
    by_name = {norm(n): g for g, n in places.items()}
    by_name[norm("Bath")] = "5404876"  # Census: "Bath (Berkeley Springs) town"
    by_name[norm("Ranson")] = "5466988"  # Census: "Ranson corporation"
    active = {n for n, d in listed.items() if d <= ON}
    want = set()
    for n in active:
        g = by_name.get(norm(n))
        if not g:
            raise ValueError(f"WV list municipality {n!r} not matched to a place")
        want.add(g)
    if want != set(city):
        raise ValueError(f"WV list vs SST: only list {sorted(want - set(city))}, only SST {sorted(set(city) - want)}")

    out = {}
    for z in ctx.zctas(STATE):
        g, f = state["general"], state["food"]
        p = ctx.place(z)
        if p and p.geoid in city:
            g, f = g + city[p.geoid]["general"], f + city[p.geoid]["food"]
        out[z] = (round(100 * g, 4), round(100 * f, 4))
    return out


def income(ctx):
    jurisdictions = {}
    by_place = {}
    for key, (geoid, name, weekly, source) in FEES.items():
        if isinstance(weekly, tuple):  # (weeks, old rate, weeks, new rate) for a mid-2026 change
            w1, r1, w2, r2 = weekly
            yearly = round(w1 * r1 + w2 * r2, 2)
            note = f"${r1:.2f} a week until May 12, 2026, then ${r2:.2f} a week (${r2 * 52:.0f} a year from 2027); shown for one earner working all of 2026."
        else:
            yearly = round(weekly * 52, 2)
            note = f"${weekly:.2f} a week for each person working in the city; shown for one earner working all year."
        jid = f"WV-{key}"
        jurisdictions[jid] = {
            "name": name,
            "state": STATE,
            "level": "city",
            "base": "wages",
            "flat": {"single": yearly, "mfj": yearly, "hoh": yearly},
            "source": source,
            "note": note,
            "situs": "work",
        }
        by_place[geoid] = jid
    assign = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p and p.geoid in by_place:
            assign[z] = [by_place[p.geoid]]
    return jurisdictions, assign
