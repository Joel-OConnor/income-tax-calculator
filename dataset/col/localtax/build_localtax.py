"""
Builds dataset/col/generated/localtax.json: the combined sales tax rate and the local income
taxes for every ZCTA on the map, from the official files in raw/tax and raw/geo.

Each state is either a row in simple.py or a module in states/<st>.py with:

  STATE = "XX"
  SOURCES = {key: {"name": ..., "url": ...}}      # every file or page the numbers come from
  NOTES = [...]                                     # what the user should know, plain English
  def sales(ctx) -> {zcta: (general %, grocery %)}  # optional when simple.py covers sales
  def income(ctx) -> (jurisdictions, {zcta: [ids]}) # optional; local income taxes

A local income tax ("jurisdiction") is a dict with these keys (see dataset/col/schema.ts, LocalTax):
  name     str    "Philadelphia wage tax"
  state    str    "PA"
  level    str    county | city | municipal | school | district | metro
  base     str    wages (gross less cafeteria plans, 401k included) | federalWages (also less 401k) | stateTaxableIncome | stateAgi | stateTax (after nonrefundable credits)
  rate     float  decimal, e.g. 0.0375 (or give brackets, or flat)
  brackets {single, mfj, hoh: [[over, rate], ...]}  marginal, ascending, first over is 0
  wholeIncome bool   the bracket rate for the whole base applies to all of it (Frederick County, MD)
  threshold {single, mfj, hoh}  only base above this is taxed
  exemption float  dollars per exemption (filer, spouse, each dependent) taken off the base
  wageCap  float  base is capped here
  flat     {single, mfj, hoh}  dollars a year instead of a rate
  minBase  {single, mfj, hoh}  owed only when the base reaches this
  source   str    a key of SOURCES
  note     str    optional
  situs    str    residence (default) | work (owed where you work) | both (residents, and non-residents working there)
  nonresidentRate float  rate for non-residents who work there (work or both taxes)
  creditGroup str  a resident's home tax is credited with what the work place's tax in the same group took
  creditLimit str  homeTax (default) | homeNonresidentRate (credit at most the home tax at its non-resident rate)

Run: oracle/.venv/bin/python dataset/col/localtax/build_localtax.py [ST ...]
With states named, only those are built and checked, and nothing is written.
"""

from __future__ import annotations

import importlib
import json
import math
import sys
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))

from ctx import COL, STATE_FIPS, Ctx, write_json  # noqa: E402
from simple import SIMPLE  # noqa: E402

STATES = sorted(STATE_FIPS.values())
EFFECTIVE = "2026-10-01"
JURISDICTION_KEYS = {
    "name", "state", "level", "base", "rate", "brackets", "wholeIncome", "threshold", "exemption",
    "wageCap", "flat", "minBase", "source", "note", "situs", "nonresidentRate", "creditGroup", "creditLimit",
}
SITUS = {"residence", "work", "both"}
CREDIT_LIMITS = {"homeTax", "homeNonresidentRate"}
LEVELS = {"county", "city", "municipal", "school", "district", "metro"}
BASES = {"wages", "federalWages", "stateTaxableIncome", "stateAgi", "stateTax"}
STATUSES = ("single", "mfj", "hoh")


def simple_sales(ctx: Ctx, st: str) -> dict[str, tuple[float, float]]:
    spec = SIMPLE[st]
    places = ctx.place_names(st)
    for g in spec.get("place", {}):
        if g not in places:
            raise ValueError(f"{st}: place {g} in simple.py is not an incorporated place")
    out = {}
    for z in ctx.zctas(st):
        g, f = spec["county"].get(ctx.county(z).geoid, (spec["general"], spec["grocery"])) if "county" in spec else (spec["general"], spec["grocery"])
        p = ctx.place(z)
        if p and p.geoid in spec.get("place", {}):
            dg, df = spec["place"][p.geoid]
            g, f = g + dg, f + df
        out[z] = (g, f)
    return out


def check_jurisdiction(st: str, jid: str, j: dict, sources: dict) -> list[str]:
    errs = []
    extra = set(j) - JURISDICTION_KEYS
    if extra:
        errs.append(f"{jid}: unknown keys {sorted(extra)}")
    if not jid.startswith(f"{st}-"):
        errs.append(f"{jid}: id must start with '{st}-'")
    if j.get("state") != st:
        errs.append(f"{jid}: state must be {st}")
    if j.get("level") not in LEVELS:
        errs.append(f"{jid}: level {j.get('level')!r}")
    if j.get("base") not in BASES:
        errs.append(f"{jid}: base {j.get('base')!r}")
    if not j.get("name"):
        errs.append(f"{jid}: no name")
    if j.get("source") not in sources:
        errs.append(f"{jid}: source {j.get('source')!r} not in SOURCES")
    ways = [k for k in ("rate", "brackets", "flat") if k in j]
    if len(ways) != 1:
        errs.append(f"{jid}: needs exactly one of rate, brackets, flat (has {ways})")
    if "rate" in j and not (0 <= j["rate"] <= 0.05 or (j["base"] == "stateTax" and j["rate"] <= 0.25)):
        errs.append(f"{jid}: rate {j['rate']} out of range (decimals, not percents)")
    if j.get("situs", "residence") not in SITUS:
        errs.append(f"{jid}: situs {j.get('situs')!r}")
    if "nonresidentRate" in j and not (0 <= j["nonresidentRate"] <= 0.05 and j.get("situs") in ("work", "both")):
        errs.append(f"{jid}: nonresidentRate needs 0 to 0.05 and situs work or both")
    if j.get("creditLimit", "homeTax") not in CREDIT_LIMITS or ("creditLimit" in j and "creditGroup" not in j):
        errs.append(f"{jid}: creditLimit {j.get('creditLimit')!r} (needs creditGroup)")
    for k in ("brackets", "threshold", "flat", "minBase"):
        if k in j and set(j[k]) != set(STATUSES):
            errs.append(f"{jid}: {k} needs single, mfj and hoh")
    if "brackets" in j:
        for s, rows in j["brackets"].items():
            if not rows or rows[0][0] != 0 or any(a[0] >= b[0] for a, b in zip(rows, rows[1:])):
                errs.append(f"{jid}: brackets[{s}] must start at 0 and ascend")
            if any(not (0 <= r <= 0.05) for _, r in rows):
                errs.append(f"{jid}: brackets[{s}] rates out of range")
    return errs


def build_state(ctx: Ctx, st: str):
    mod = None
    path = HERE / "states" / f"{st.lower()}.py"
    if path.exists():
        mod = importlib.import_module(f"states.{st.lower()}")
    if mod is None and st not in SIMPLE:
        raise ValueError(f"{st}: no module in states/ and no entry in simple.py")
    sources = dict(SIMPLE.get(st, {}).get("sources", {}))
    notes = list(SIMPLE.get(st, {}).get("notes", []))
    if mod:
        sources.update(getattr(mod, "SOURCES", {}))
        notes += [n for n in getattr(mod, "NOTES", []) if n not in notes]
    sales = mod.sales(ctx) if mod and hasattr(mod, "sales") else simple_sales(ctx, st)
    jurisdictions, assign = mod.income(ctx) if mod and hasattr(mod, "income") else ({}, {})

    errs = []
    zctas = set(ctx.zctas(st))
    missing = zctas - set(sales)
    if missing:
        errs.append(f"sales missing {len(missing)} ZCTAs, e.g. {sorted(missing)[:5]}")
    stray = set(sales) - zctas
    if stray:
        errs.append(f"sales has {len(stray)} ZCTAs from other states, e.g. {sorted(stray)[:5]}")
    for z, (g, f) in sales.items():
        if not (0 <= g <= 13.5 and 0 <= f <= 13.5) or math.isnan(g) or math.isnan(f):
            errs.append(f"{z}: rate out of range {(g, f)}")
            break
    for jid, j in jurisdictions.items():
        errs += check_jurisdiction(st, jid, j, sources)
    for z, ids in assign.items():
        if z not in zctas:
            errs.append(f"income assigns {z}, not a {st} ZCTA")
            break
        for i in ids:
            if i not in jurisdictions:
                errs.append(f"{z}: unknown jurisdiction {i}")
                break
    unused = set(jurisdictions) - {i for ids in assign.values() for i in ids}
    if unused and len(unused) > 0.5 * max(1, len(jurisdictions)):
        errs.append(f"{len(unused)} of {len(jurisdictions)} jurisdictions apply to no ZCTA, e.g. {sorted(unused)[:5]}")
    if errs:
        raise ValueError(f"{st}:\n  " + "\n  ".join(errs[:20]))
    return {
        "sales": {z: [round(g, 4), round(f, 4)] for z, (g, f) in sales.items()},
        "jurisdictions": jurisdictions,
        "assign": {z: ids for z, ids in assign.items() if ids},
        "sources": sources,
        "notes": notes,
        "unused": sorted(unused),
    }


def cross_check() -> dict[str, float]:
    """Tax Foundation midyear 2026 combined rates, for the report only."""
    path = COL / "localtax" / "crosscheck.json"
    return json.loads(path.read_text()) if path.exists() else {}


def main(argv: list[str]) -> None:
    ctx = Ctx()
    only = [a.upper() for a in argv]
    results = {}
    failed = []
    for st in only or STATES:
        try:
            results[st] = build_state(ctx, st)
        except Exception as e:  # report every state's problems in one run
            failed.append(st)
            print(f"FAIL {e}" if isinstance(e, ValueError) else f"FAIL {st}: {type(e).__name__}: {e}")
    tf = cross_check()
    print(f"{'st':3} {'zctas':>6} {'mean':>6} {'min':>6} {'max':>6} {'TF':>6} {'diff':>6} {'local':>6}")
    for st, r in results.items():
        g = [v[0] for v in r["sales"].values()]
        mean = sum(g) / len(g)
        t = tf.get(st)
        flag = "  <-- check" if t is not None and abs(mean - t) > 1.0 else ""
        print(
            f"{st:3} {len(g):6} {mean:6.2f} {min(g):6.2f} {max(g):6.2f} "
            f"{'' if t is None else f'{t:6.2f}':>6} {'' if t is None else f'{mean - t:+6.2f}':>6} "
            f"{len(r['assign']):6}{flag}"
        )
        if r["unused"]:
            print(f"    {len(r['unused'])} jurisdictions apply to no ZCTA")
    if failed:
        print(f"Failed: {' '.join(failed)}")
        sys.exit(1)
    if only:
        return
    out = {
        "schemaVersion": 1,
        "effective": EFFECTIVE,
        "sales": {z: v for r in results.values() for z, v in sorted(r["sales"].items())},
        "local": {z: ids for r in results.values() for z, ids in sorted(r["assign"].items())},
        "jurisdictions": {k: v for r in results.values() for k, v in sorted(r["jurisdictions"].items())},
        "sources": {k: v for r in results.values() for k, v in r["sources"].items()},
        "notes": {st: r["notes"] for st, r in results.items()},
    }
    write_json(COL / "generated" / "localtax.json", out)
    print(f"wrote generated/localtax.json: {len(out['sales'])} ZCTAs, {len(out['jurisdictions'])} local income taxes")


if __name__ == "__main__":
    main(sys.argv[1:])
