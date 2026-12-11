"""Export the committed Relate store as ui/public/seed.json for the in-browser (WASM) demo.

The browser rebuilds the same graph inside @relate/relate-wasm from this file, then computes the NEAR
edges itself with point.distance. Everything is ordered, so the output is reproducible.
Usage: python3 src/export_seed.py
"""
import json, os
from relate_cli import query, ROOT

def main():
    q = query
    seed = dict(
        zones=q("MATCH (z:Zone)-[:IN_HUB]->(h:Hub) RETURN z.name AS name, h.name AS hub, z.loc.latitude AS lat, z.loc.longitude AS lon ORDER BY name"),
        dests=[r["name"] for r in q("MATCH (d:Dest) RETURN d.name AS name ORDER BY name")],
        couriers=[],
        sellers=q("MATCH (s:Seller)-[:PICKS_UP_FROM]->(z:Zone) RETURN s.id AS id, z.name AS zone, s.orders AS orders, "
                  "s.category AS cat, s.avg_kg AS kg, s.loc.latitude AS lat, s.loc.longitude AS lon ORDER BY id"),
        ships=q("MATCH (s:Seller)-[x:SHIPS_ON]->(d:Dest) RETURN s.id AS s, d.name AS d, x.orders AS n ORDER BY s, d"),
    )
    couriers = {}
    for r in q("MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) RETURN c.name AS c, c.base AS base, t.from_orders AS m, t.discount AS d ORDER BY c, m"):
        couriers.setdefault(r["c"], dict(name=r["c"], base=r["base"], tiers=[]))["tiers"].append([r["m"], r["d"]])
    seed["couriers"] = list(couriers.values())
    out = os.path.join(ROOT, "ui", "public", "seed.json")
    os.makedirs(os.path.dirname(out), exist_ok=True)
    with open(out, "w") as f: json.dump(seed, f, separators=(",", ":"))
    print(f"wrote {out}: {len(seed['sellers'])} sellers, {len(seed['ships'])} ships, {len(seed['zones'])} zones, "
          f"{os.path.getsize(out)//1024} KB")

if __name__ == "__main__":
    main()
