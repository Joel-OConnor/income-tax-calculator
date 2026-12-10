"""Shows what the build gives some ZCTAs: geography, sales tax, and local income taxes.

  oracle/.venv/bin/python dataset/col/localtax/show.py OH 43215 44106 45202
"""

import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

from build_localtax import build_state  # noqa: E402
from ctx import Ctx  # noqa: E402

st, zips = sys.argv[1].upper(), sys.argv[2:]
ctx = Ctx()
r = build_state(ctx, st)
for z in zips or ctx.zctas(st)[:10]:
    p = ctx.place(z, incorporated_only=False)
    c = ctx.cousub(z)
    print(f"{z}  county {ctx.county(z).geoid} {ctx.county(z).name}")
    print(f"       place {p.geoid + ' ' + p.name + f' ({p.share:.0%})' if p else '-'}   cousub {c.geoid + ' ' + c.name if c else '-'}")
    print(f"       sales general {r['sales'][z][0]}%  grocery {r['sales'][z][1]}%")
    for i in r["assign"].get(z, []):
        j = r["jurisdictions"][i]
        how = j.get("rate", j.get("brackets", j.get("flat")))
        print(f"       local {i}: {j['name']} | {j['base']} | {how}")
