"""Illinois sales tax from the IDOR machine readable rate files.

General merchandise: ordmache-prior.txt (county/municipality file, rates effective 2026-08-01,
layout: IDOR "Sales Tax Machine Readable File Guide - County/Municipality"). Fixed width:
  0-10 location ID (first 3 digits = IDOR county number), 10-35 location name, 35-60 county,
  60 address override flag, 61-69 effective date, 69-74 GM high rate, 74-79 food/drug high,
  79-84 GM low, 84-89 food/drug low, ..., 132-140 prior effective, 140-148 prior end,
  148-153 prior GM high, 153-158 prior food/drug high, ...
When the override flag is Y (business districts, Metro East partial areas) the GM rates are
zero and the addendum address file ordmacha-prior.txt holds them; there the location-wide base
is the record without an address (suffix R00, or R10 in Metro East). Business district rates
on specific commercial addresses are not applied.

High vs low: the high rate includes the Metro East Mass Transit District (Madison and St. Clair
counties). Locations wholly outside it carry high = low, so the high rate is used everywhere.

Groceries: grocerymache-current.txt (Grocery Machine Readable File Guide): 0-10 ID, 10-35 name,
35-60 county, 60-68 effective, 68-73 high, 73-78 low, 78 override, 79-87 prior effective,
87-95 prior end, 95-100 prior high, 100-105 prior low. It is the whole local rate on qualifying
food (municipal or county 1% grocery tax + NITA + MED); the state rate on groceries is 0 in 2026.
The file already carries some 2027-01-01 rates, so the prior fields are used for those.
"""

from collections import defaultdict

from ctx import TAX, norm

STATE = "IL"
ON = "20261001"

SOURCES = {
    "il-ordmache": {
        "name": "Illinois DOR, sales tax rate machine readable file, county/municipality (effective 2026-08-01)",
        "url": "https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/ordmache-prior.txt",
    },
    "il-ordmacha": {
        "name": "Illinois DOR, addendum address rate file (effective 2026-08-01)",
        "url": "https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/ordmacha-prior.txt",
    },
    "il-grocery": {
        "name": "Illinois DOR, grocery machine readable file",
        "url": "https://tax.illinois.gov/content/dam/soi/en/web/tax/research/taxrates/documents/salestaxrates/grocerymache-current.txt",
    },
    "il-layout": {
        "name": "Illinois DOR, sales tax machine readable file guide (county/municipality)",
        "url": "https://tax.illinois.gov/research/taxrates/sales-tax-rate-machine-readable-files/sales-tax-machine-readable-file-guide-county-municipality.html",
    },
}

NOTES = [
    "Rates are from the Illinois DOR rate files for 2026-10-01: the 6.25% state rate plus county, city, NITA (Chicago area transit) and Metro East transit taxes.",
    "The state tax on groceries ended 2026-01-01. The grocery rate shown is the local 1% grocery tax where a city or county adopted it, plus the transit taxes.",
    "Business district taxes on specific shopping areas are left out, and Metro East ZIPs get the transit district rate.",
    "Chicago did not adopt the 1% grocery tax, so its 1.5% grocery rate is the NITA transit tax alone.",
]


# IDOR spellings that differ from the 2020 Census place name. Barclay (Sangamon) and Cahokia
# Heights (St. Clair, merged from Cahokia, Alorton and Centreville in 2021) are newer than the
# 2020 places; Cahokia Heights' rate equals the old villages' records still in the file.
ALIASES = {"BUREAU": "Bureau Junction", "SAINTE MARIE": "Ste. Marie", "NEW MILLFORD": "New Milford"}


def _key(name: str) -> str:
    return norm(ALIASES.get(name, name))


def _pct(s: str) -> float:
    return int(s) / 1000.0  # v99999: 06250 -> 6.250%


def _lines(name):
    with open(TAX / name, encoding="latin-1") as f:
        return [l.rstrip("\n") for l in f if l.strip()]


def _general():
    """{location ID: (name, county, GM high %)} in effect on ON."""
    base = {}
    for l in _lines("IL_ordmacha-prior.txt"):
        suf = l[10:13]
        if suf not in ("R00", "R10") or l[63:98].strip():
            continue
        r = l[98:]
        # address file record after the address: eff(8) GMH FDH GML FDL ovr(1) purchases(20) ovr(1) prior eff, end, prior rates
        if r[0:8] <= ON:
            rate = _pct(r[8:13])
        elif r[50:58] <= ON <= r[58:66]:
            rate = _pct(r[66:71])
        else:
            continue
        # R00 wins over R10 if both exist
        if suf == "R00" or l[:10] not in base:
            base[l[:10]] = rate
    out = {}
    for l in _lines("IL_ordmache-prior.txt"):
        lid, name, county = l[:10], l[10:35].strip(), l[35:60].strip()
        if not county:
            continue
        if l[61:69] <= ON:
            ovr, rate = l[60], _pct(l[69:74])
        elif l[132:140] <= ON <= l[140:148]:
            ovr, rate = "N", _pct(l[148:153])
        else:
            raise ValueError(f"IL: no rate on {ON} for {lid} {name}")
        if ovr == "Y" or rate == 0:
            rate = base.get(lid)
        out[lid] = (name, county, rate)
    # A few override locations have no base record (e.g. the St. Clair part of Columbia): use
    # the same municipality's base in its other county.
    by_name = defaultdict(list)
    for lid, (n, c, r) in out.items():
        if r:
            by_name[n].append(r)
    for lid, (n, c, r) in list(out.items()):
        if not r:
            if not by_name[n]:
                raise ValueError(f"IL: no base rate for {lid} {n}")
            out[lid] = (n, c, by_name[n][0])
    return out


def _grocery():
    out = {}
    for l in _lines("IL_grocerymache-current.txt"):
        lid = l[:10]
        if l[60:68] <= ON:
            out[lid] = _pct(l[68:73])
        elif l[79:87] <= ON <= l[87:95]:
            out[lid] = _pct(l[95:100])
        else:
            raise ValueError(f"IL grocery: no rate on {ON} for {lid}")
    return out


def sales(ctx):
    gen = _general()
    groc = _grocery()
    cby = ctx.county_by_name(STATE)
    county_rec = {}  # county FIPS -> location ID of the unincorporated record
    cities = defaultdict(list)  # norm(name) -> [(county FIPS, location ID)]
    for lid, (name, county, _) in gen.items():
        fips = cby.get(norm(county))
        if fips is None:
            raise ValueError(f"IL: county {county!r} not matched")
        if fips != f"17{2 * int(lid[:3]) - 1:03d}":
            raise ValueError(f"IL: county order mismatch {lid} {county} {fips}")
        if lid[4:8] == "5000":
            county_rec[fips] = lid
        else:
            cities[_key(name)].append((fips, lid))
    if len(county_rec) != 102:
        raise ValueError(f"IL: {len(county_rec)} county records")

    places = ctx.place_names(STATE)
    pnorm = {norm(n) for n in places.values()}
    missing = sorted(k for k in cities if k not in pnorm)
    if len(missing) > 3:
        raise ValueError(f"IL: {len(missing)} IDOR cities match no Census place, e.g. {missing[:20]}")

    out = {}
    for z in ctx.zctas(STATE):
        cfips = ctx.county(z).geoid
        lid = county_rec[cfips]
        p = ctx.place(z)
        if p:
            cands = cities.get(norm(p.name), [])
            if cands:
                zc = {c.geoid for c in ctx.counties(z)}
                pick = [x for x in cands if x[0] == cfips] or [x for x in cands if x[0] in zc] or cands
                lid = pick[0][1]
        out[z] = (gen[lid][2], groc.get(lid, 0.0))
    return out


if __name__ == "__main__":
    import sys

    from ctx import Ctx

    ctx = Ctx()
    gen = _general()
    places = {norm(n) for n in ctx.place_names(STATE).values()}
    for lid, (n, c, r) in sorted(gen.items()):
        if lid[4:8] != "5000" and _key(n) not in places:
            print("unmatched", lid, n, c, r)
    unplaced = defaultdict(int)
    from collections import Counter
    names = {_key(n) for n, c, r in gen.values()}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        if p and norm(p.name) not in names:
            unplaced[p.name] += 1
    print("places with no IDOR record:", dict(unplaced))
