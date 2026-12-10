"""Alaska: no state sales tax. Borough and city sales taxes from the Alaska Remote Seller Sales Tax
Commission (ARSSTC) rate sheet for October 1, 2026.

A ZCTA pays its borough's rate (Haines Borough: the townsite rate in the Haines CDP, the Excursion
Inlet rate there, the rural rate elsewhere), plus the city rate when a member city covers most of
its land (the usual land-majority rule, as the research plan says: the ZIP sheet's in-city row is
used only when the ZCTA's place is that city).

Alaska ZCTAs are mostly wilderness around one town, so this leaves out the city rate in ZIPs
like Kodiak, Ketchikan, Seward, Nome, Kotzebue, Homer, Kenai and Wasilla, where the town is a small
share of the land. An earlier version applied the post office's city there, but without
population weights it couldn't tell town-centred ZIPs from ones with big unincorporated suburbs
(Kodiak and Ketchikan have both), so it was dropped for consistency with the other states.

On October 1 the seasonal rates are the October-March ones, which the sheet's main table already
shows. Kenai Peninsula Borough and Homer tax groceries only June to August, so groceries
are untaxed there on October 1; every other member taxes them at the general rate.

The ZIP version of the sheet is a cross-check, printed when a ZCTA's rate is none of the totals it
lists for that ZIP (the known ones are USPS ZIPs that cross borough lines).
"""

from __future__ import annotations

import re

from ctx import TAX, norm, xlsx_rows

STATE = "AK"

SOURCES = {
    "ak-arsstc-rates": {
        "name": "Alaska Remote Seller Sales Tax Commission, sales tax rate sheet effective October 1, 2026",
        "url": "https://arsstc.org/wp-content/uploads/2026/10/ARSSTC-Sales-Tax-Rate-Sheet-10-1-26.xlsx",
    },
    "ak-arsstc-zip": {
        "name": "Alaska Remote Seller Sales Tax Commission, sales tax rate sheet with ZIP codes, October 1, 2026",
        "url": "https://arsstc.org/wp-content/uploads/2026/10/ARRSTC-Sales-Tax-Rate-Sheet-with-Zip-Codes-10-1-2026.xlsx",
    },
}

NOTES = [
    "No state sales tax. Rates are borough and city taxes for members of the Alaska Remote Seller Sales Tax Commission, at their October rates (several towns charge more in summer).",
    "A town's rate is used only where the town covers most of the ZIP's land. Most Alaska ZIPs are mostly wilderness, so ZIPs around Kodiak, Ketchikan, Seward, Nome, Homer, Kenai and Wasilla show only the borough rate (or 0%), and people inside those towns pay more.",
    "Towns that tax sales but aren't commission members are missing and show 0%. Anchorage, Fairbanks and the Mat-Su Borough have no sales tax.",
    "Groceries are untaxed in the Kenai Peninsula Borough and Homer from September to May; other towns are assumed to tax them at the full rate.",
]

RATES = TAX / "AK_rates.xlsx"
ZIPS = TAX / "AK_rates_by_zip.xlsx"

# Taxed on groceries only June to August (sheet: "Member cities with seasonal grocery rates").
GROCERY_SEASONAL = {"kenaipeninsula", "homer"}


def _key(name: str) -> str:
    s = re.sub(r"(?i)\b(city and borough|census tract|census area|borough|municipality of|municipality)\b", " ", name)
    return norm(s)


def table():
    """(boroughs {key: rate %}, cities {key: (borough key, rate %)}) from the jurisdiction sheet."""
    rows = xlsx_rows(RATES, 0)
    start = next(i for i, r in enumerate(rows) if r[0] == "Borough / Census Tract Name") + 1
    boroughs, cities = {}, {}
    for r in rows[start:]:
        if not r[0] or str(r[0]).startswith("Items highlighted"):
            break
        b = str(r[0]).strip()
        if r[1] is not None:
            boroughs[_key(b)] = round(r[1] * 100, 4)
        if r[6]:
            cities[_key(str(r[6]))] = (_key(b), round(r[7] * 100, 4))
    return boroughs, cities


def sales(ctx):
    boroughs, cities = table()
    # Haines Borough rows: the borough row is the townsite, plus a rural row and Excursion Inlet.
    haines_rural = boroughs.pop("hainesrural")
    excursion = cities.pop("excursioninlet")[1]

    county_key = {g: _key(n) for g, n in ctx.county_names(STATE).items()}
    keys = set(county_key.values())
    for b in boroughs:
        if b not in keys:
            raise ValueError(f"AK: borough {b} not matched")
    places = {}
    for g, n in ctx.place_names(STATE).items():
        places.setdefault(_key(n), g)
    city_rate = {}
    for c, (_, rate) in cities.items():
        g = places.get(c)
        if not g:
            raise ValueError(f"AK: city {c} not matched to a Census place")
        city_rate[g] = (c, rate)

    out = {}
    for z in ctx.zctas(STATE):
        bk = county_key[ctx.county(z).geoid]
        g = f = 0.0
        if bk == "haines":
            any_place = ctx.place(z, incorporated_only=False)
            name = _key(any_place.name) if any_place else ""
            g = boroughs["haines"] if name == "haines" else excursion if name == "excursioninlet" else haines_rural
            f = g
        elif bk in boroughs:
            g = boroughs[bk]
            f = 0.0 if bk in GROCERY_SEASONAL else g
        p = ctx.place(z)
        if p and p.geoid in city_rate:
            c, rate = city_rate[p.geoid]
            g += rate
            f += 0.0 if c in GROCERY_SEASONAL else rate
        out[z] = (g, f)
    _cross_check(ctx, out)
    return out


def _cross_check(ctx, out) -> None:
    """Print ZCTAs whose rate is none of the totals the ZIP sheet lists for that ZIP."""
    rows = xlsx_rows(ZIPS, 0)
    head = {h: i for i, h in enumerate(rows[0])}
    totals: dict[str, set[float]] = {}
    for r in rows[1:]:
        if r[0] is None:
            continue
        z = str(r[0]).strip().zfill(5)
        totals.setdefault(z, set()).add(round(float(r[head["totalsalestax"]] or 0), 4))
    for z, (g, _) in out.items():
        if z in totals and round(g, 4) not in totals[z]:
            print(f"AK cross-check: {z} gets {g}, ZIP sheet lists {sorted(totals[z])}")
        if z not in totals and g:
            print(f"AK cross-check: {z} gets {g}, not on the ZIP sheet")
