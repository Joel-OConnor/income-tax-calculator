"""Vermont: 6% state sales tax plus a 1% local option tax in the towns and cities that levy it.

Vermont's towns and cities are Census county subdivisions, and the SST rate file keys each
local option tax by its 5-digit county subdivision FIPS code (jurisdiction type 1). One code,
24400, is Essex Junction, which split from Essex town in 2022 and is a Census place in the 2020
geography rather than a county subdivision, so it is matched as a place.

Every point in Vermont is inside some town, so there are no unincorporated areas. A ZCTA takes
the rate most of its residents pay. Town-center ZIPs reach far into rural neighbor towns
(05301 is 22% Brattleboro by land but mostly Brattleboro by residents), so land share alone
misses many local option towns. Residents of each town part are estimated from the ACS 2024
population of each place and of each town's area outside places (see ny.resident_estimate).
Near ties (under 1.15 to 1) and empty ZIPs fall back to land: the town covering most of the
ZCTA's land, or the largest share when none has a majority.

Food is exempt from the state tax, and the local option sales tax uses the state base, so
groceries are 0%. The 1% local option meals and rooms taxes aren't sales tax and are left out.
"""

from collections import defaultdict

from ctx import TAX, sst_rates
from states.ny import SOURCES as NY_SOURCES, most_residents, resident_estimate

STATE = "VT"
FIPS = "50"

SOURCES = {
    "vt-sst-rates": {
        "name": "Streamlined Sales Tax Governing Board, Vermont rate file VTR2027Q1NOV20 (rows in effect 2026-10-01)",
        "url": "https://www.streamlinedsalestax.org/ratesandboundry/Rates/VTR2027Q1NOV20.zip",
    },
    "acs-b01003": NY_SOURCES["acs-b01003"],
}

NOTES = [
    "6% everywhere, plus 1% in the towns and cities with a local option sales tax (37 of them as of October 2026, including Burlington, Manchester and Stowe).",
    "Groceries are exempt. Restaurant meals pay a separate 9% meals tax, which isn't modeled.",
    "A ZIP that spans several towns gets the rate most of its residents pay (estimated from Census population), so people in the outlying towns of a split ZIP may pay a different rate. Essex Junction (05452) and Vergennes (05491) hold about half their ZIP's residents and show 6%.",
    "Killington's local option tax isn't in the official SST rate file and is left out.",
]

FILE = TAX / "VT_SST_rates_2027Q1.zip"
ESSEX_JUNCTION = "5024400"  # place, not a county subdivision, in 2020 Census geography
# ACS 2024 has Essex Junction as its own town; fold it back into 2020's Essex town.
REMAP = (("5000724400", "5000724175"),)


def local_option(ctx) -> tuple[float, dict[str, float], dict[str, float]]:
    """State rate %, {cousub GEOID: local %}, {place GEOID: local %} in effect 2026-10-01."""
    rows = sst_rates(FILE)
    state = [r for r in rows if r["type"] == "45"]
    if len(state) != 1:
        raise ValueError(f"VT: expected one state row, got {state}")
    by_code = {g[5:]: g for g in ctx.cousub_names(STATE)}
    places = ctx.place_names(STATE)
    cousubs, place_rates = {}, {}
    for r in rows:
        if r["type"] == "45":
            continue
        if r["type"] not in ("1", "01"):
            raise ValueError(f"VT: unexpected jurisdiction type {r}")
        code = r["code"]
        if code in by_code:
            cousubs[by_code[code]] = r["general"] * 100
        elif FIPS + code == ESSEX_JUNCTION and ESSEX_JUNCTION in places:
            place_rates[ESSEX_JUNCTION] = r["general"] * 100
        else:
            raise ValueError(f"VT: local code {code} matches no town or city")
    return state[0]["general"] * 100, cousubs, place_rates


def town(ctx, z: str):
    c = ctx.cousub(z)
    if c:
        return c
    subs = ctx.cousubs(z)
    return subs[0] if subs else None


def sales(ctx):
    state, cousubs, places = local_option(ctx)

    def rate(sub: str | None, place: str | None = None) -> float:
        local = places.get(place, cousubs.get(sub, 0.0))
        return round(state + local, 4)

    out = {}
    for z in ctx.zctas(STATE):
        p = ctx.place(z)
        t = town(ctx, z)
        land_rule = rate(t.geoid if t else None, p.geoid if p else None)
        by_sub, by_place = resident_estimate(ctx, STATE, z, REMAP)
        weights: dict = defaultdict(float)
        for sub, w in by_sub.items():
            in_lot_place = 0.0
            for (s, place), pw in by_place.items():
                if s == sub and place in places:
                    weights[rate(sub, place)] += pw
                    in_lot_place += pw
            weights[rate(sub)] += w - in_lot_place
        out[z] = (most_residents(weights, land_rule), 0.0)
    return out
