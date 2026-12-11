"""Generate a synthetic small-seller shipping graph and load it into Relate.

All data is synthetic. Courier rate cards are illustrative (calibrated to the problem
statement: ~40-50% off at ~1,000+ shipments per lane), not real rate cards.
Usage: python3 src/gen.py [--sellers 400] [--seed 7]
"""
import argparse, math, os, random
from relate_cli import query, batched, DB

MAX_NEAR_KM = 80  # NEAR edges are stored up to this distance; pool.py filters by its radius

ZONES = {  # zone -> (hub, lat, lon)
    "Mumbai": ("Mumbai", 19.076, 72.877), "Thane": ("Mumbai", 19.218, 72.978),
    "Navi Mumbai": ("Mumbai", 19.033, 73.030), "Pune": ("Mumbai", 18.520, 73.857),
    "Delhi": ("Delhi NCR", 28.614, 77.209), "Gurgaon": ("Delhi NCR", 28.459, 77.027),
    "Noida": ("Delhi NCR", 28.535, 77.391), "Faridabad": ("Delhi NCR", 28.408, 77.318),
    "Bengaluru": ("Bengaluru", 12.972, 77.594), "Mysuru": ("Bengaluru", 12.296, 76.639),
    "Hosur": ("Bengaluru", 12.737, 77.826),
    "Chennai": ("Chennai", 13.083, 80.270), "Kanchipuram": ("Chennai", 12.835, 79.700),
    "Vellore": ("Chennai", 12.916, 79.133),
    "Hyderabad": ("Hyderabad", 17.385, 78.487), "Secunderabad": ("Hyderabad", 17.440, 78.498),
    "Warangal": ("Hyderabad", 17.969, 79.594),
    "Kolkata": ("Kolkata", 22.573, 88.364), "Howrah": ("Kolkata", 22.596, 88.264),
    "Siliguri": ("Kolkata", 26.727, 88.395),
}
HUB_W = {"Mumbai": 5, "Delhi NCR": 6, "Bengaluru": 5, "Chennai": 3, "Hyderabad": 3, "Kolkata": 2}
DESTS = ["Mumbai", "Delhi", "Bengaluru", "Chennai", "Hyderabad", "Kolkata", "Jaipur", "Lucknow", "Ahmedabad", "Patna"]
DEST_W = [5, 6, 5, 3, 3, 2, 2, 2, 2, 1]
CATEGORIES = ["apparel", "cosmetics", "home decor", "jewellery", "electronics acc.", "food"]
# base INR/shipment and (min monthly shipments on a lane, discount) tiers
COURIERS = {
    "SwiftEx":    dict(base=84, tiers=[(0, 0.00), (300, 0.12), (600, 0.25), (1000, 0.40)]),
    "RoadRunner": dict(base=78, tiers=[(0, 0.00), (400, 0.10), (800, 0.25), (1200, 0.45)]),
    "IndiaPost+": dict(base=92, tiers=[(0, 0.00), (250, 0.08), (600, 0.20), (1000, 0.35)]),
}

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--sellers", type=int, default=400)
    ap.add_argument("--seed", type=int, default=7)
    a = ap.parse_args()
    rnd = random.Random(a.seed)
    if os.path.exists(DB):
        os.remove(DB)

    q = lambda c, **p: query(c, **p)
    for h in HUB_W:
        q("CREATE (:Hub {name:$n})", n=h)
    batched("UNWIND $rows AS r MATCH (h:Hub {name:r.hub}) "
            "CREATE (:Zone {name:r.name, loc:point({latitude:r.lat, longitude:r.lon})})-[:IN_HUB]->(h)",
            [dict(name=z, hub=h, lat=la, lon=lo) for z, (h, la, lo) in ZONES.items()])
    batched("UNWIND $rows AS r CREATE (:Dest {name:r.name})", [dict(name=d) for d in DESTS])
    for c, v in COURIERS.items():
        q("CREATE (c:Courier {name:$n, base:$b}) WITH c UNWIND $tiers AS t "
          "CREATE (c)-[:HAS_TIER]->(:Tier {from_orders:t.m, discount:t.d})",
          n=c, b=v["base"], tiers=[dict(m=m, d=d) for m, d in v["tiers"]])

    zones_by_hub = {h: [z for z, (hh, _, _) in ZONES.items() if hh == h] for h in HUB_W}
    sellers, ships = [], []
    for i in range(a.sellers):
        h = rnd.choices(list(HUB_W), list(HUB_W.values()))[0]
        z = rnd.choice(zones_by_hub[h])
        _, la, lo = ZONES[z]
        orders = rnd.randint(50, 200)
        k = rnd.choice([2, 3, 3, 4, 5])
        dests = []
        while len(dests) < k:  # popularity-weighted destinations, no repeats
            d = rnd.choices(DESTS, DEST_W)[0]
            if d not in dests: dests.append(d)
        w = [rnd.random() ** 2 + 0.1 for _ in dests]
        alloc = [max(1, round(orders * x / sum(w))) for x in w]
        sid = f"S{i:03d}"
        sellers.append(dict(id=sid, zone=z, orders=sum(alloc), cat=rnd.choice(CATEGORIES),
                            kg=round(rnd.uniform(0.2, 2.0), 1),
                            lat=la + rnd.uniform(-0.08, 0.08), lon=lo + rnd.uniform(-0.08, 0.08)))
        ships += [dict(s=sid, d=d, n=n) for d, n in zip(dests, alloc)]
    batched("UNWIND $rows AS r MATCH (z:Zone {name:r.zone}) "
            "CREATE (s:Seller {id:r.id, orders:r.orders, category:r.cat, avg_kg:r.kg, "
            "loc:point({latitude:r.lat, longitude:r.lon})})-[:PICKS_UP_FROM]->(z)", sellers, 100)
    batched("UNWIND $rows AS r MATCH (s:Seller {id:r.s}), (d:Dest {name:r.d}) "
            "CREATE (s)-[:SHIPS_ON {orders:r.n}]->(d)", ships)
    # Spatial affinity graph: sellers whose pickups are close enough to share one courier run.
    q("MATCH (a:Seller), (b:Seller) WHERE a.id < b.id "
      "WITH a, b, point.distance(a.loc, b.loc) / 1000.0 AS km WHERE km <= $maxkm "
      "CREATE (a)-[:NEAR {km: km}]->(b)", maxkm=MAX_NEAR_KM)
    n = q("MATCH ()-[r:NEAR]->() RETURN count(r) AS n")[0]["n"]
    print(f"loaded {len(sellers)} sellers, {len(ships)} seller-destination edges, {n} NEAR edges into {DB}")

if __name__ == "__main__":
    main()
