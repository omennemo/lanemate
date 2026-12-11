"""Write Python's pool-discovery results for a grid of settings to ui/test/reference.json.

The browser engine (ui/src/engine/core.js) is a port of model.py + app.build_state; `npm test` in ui/
checks it reproduces these results exactly. Usage: python3 src/export_reference.py
"""
import json, os
from relate_cli import ROOT
import app

GRID = [(r, c, s) for r in (20.0, 40.0, 80.0) for s in (0.5, 1.0) for c in (2000.0,)] + \
       [(40.0, c, 0.75) for c in (0.0, 10000.0, 25000.0)] + [(60.0, 1000.0, 0.75), (40.0, 2000.0, 1.0)]

def main():
    refs = []
    for radius, cost, scale in GRID:
        st = dict(app.build_state(radius, cost, scale)); st.pop("ms", None)
        refs.append(st)
    out = os.path.join(ROOT, "ui", "test", "reference.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w") as f: json.dump(refs, f, separators=(",", ":"))
    print(f"wrote {out}: {len(refs)} settings, {os.path.getsize(out)//1024} KB")

if __name__ == "__main__":
    main()
