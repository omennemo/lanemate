"""Discover pools over the NEAR graph, price them IN the graph, validate, and write results.

Usage: python3 src/pool.py [--radius 40] [--pool-cost 2000]
Writes: Pool nodes, (Seller)-[:MEMBER_OF]->(Pool), (Pool)-[:SHIPS_TO {volume,courier,rate,...}]->(Dest)
and data/results.json (strategy comparison + sensitivity, used by report.py).
"""
import argparse, json, os
from collections import Counter
from relate_cli import query, batched, ROOT
from model import Market, load, discover_pools, evaluate, group_by, net_value, vsum

def write_pools(groups, sellers, pool_cost, market, scale=1.0):
    """Write pools into the graph. `scale` = share of the Tier discounts couriers grant (what-if), applied in Cypher too."""
    query("MATCH (p:Pool) DETACH DELETE p")
    query("MATCH (s:Seller) SET s.pooled = false, s.pool = null, s.saving_inr = 0.0")
    groups = sorted(groups, key=lambda g: (-len(g), sorted(g)[0]))
    meta, mem = [], []
    for i, g in enumerate(groups, 1):
        pid = f"P{i:02d}"
        zone, _ = Counter(sellers[s]["zone"] for s in g).most_common(1)[0]
        nz = len({sellers[s]["zone"] for s in g})
        meta.append(dict(id=pid, name=zone + (f" +{nz-1} zones" if nz > 1 else ""), size=len(g), cost=pool_cost))
        mem += [dict(s=s, p=pid) for s in g]
    batched("UNWIND $rows AS r CREATE (:Pool {id:r.id, name:r.name, size:r.size, cost:r.cost})", meta)
    batched("UNWIND $rows AS r MATCH (s:Seller {id:r.s}), (p:Pool {id:r.p}) CREATE (s)-[:MEMBER_OF]->(p)", mem)
    # Lane volumes: pure graph aggregation (seller -> pool, seller -> destination)
    query("MATCH (p:Pool)<-[:MEMBER_OF]-(s:Seller)-[x:SHIPS_ON]->(d:Dest) "
          "WITH p, d, sum(x.orders) AS vol CREATE (p)-[:SHIPS_TO {volume: vol}]->(d)")
    # Pricing: cheapest courier tier for each lane volume, read from (Courier)-[:HAS_TIER]->(Tier)
    query("MATCH (p:Pool)-[st:SHIPS_TO]->(:Dest) "
          "CALL (st) { MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) WHERE t.from_orders <= st.volume "
          "WITH c, max(t.from_orders) AS m MATCH (c)-[:HAS_TIER]->(t2:Tier {from_orders: m}) "
          "RETURN c.name AS courier, c.base * (1 - $scale * t2.discount) AS rate, $scale * t2.discount AS disc "
          "ORDER BY rate, courier LIMIT 1 } "
          "SET st.courier = courier, st.rate = rate, st.discount = disc, st.saving = st.volume * ($retail - rate)",
          retail=market.retail, scale=scale)
    query("MATCH (p:Pool)-[st:SHIPS_TO]->(:Dest) WITH p, sum(st.saving) AS g, sum(st.volume) AS v "
          "SET p.volume = v, p.gross_saving = g, p.net_saving = g - p.cost, p.tier_scale = $scale", scale=scale)
    query("MATCH (s:Seller)-[:MEMBER_OF]->(p:Pool), (s)-[x:SHIPS_ON]->(d:Dest), (p)-[st:SHIPS_TO]->(d) "
          "WITH s, p, sum(x.orders * ($retail - st.rate)) AS g "
          "SET s.pooled = true, s.pool = p.id, s.saving_inr = g - p.cost / p.size", retail=market.retail)

def validate(groups, sellers, market, pool_cost):
    """Cross-check: the graph's Cypher pricing must equal the Python model's."""
    lanes = query("MATCH (p:Pool)-[st:SHIPS_TO]->(d:Dest) RETURN p.id AS p, d.name AS d, st.volume AS v, st.rate AS r")
    bad = [l for l in lanes if abs(l["r"] - market.rate(l["v"])[0]) > 1e-9]
    assert not bad, f"graph pricing disagrees with model on {len(bad)} lanes, e.g. {bad[:2]}"
    g_net = query("MATCH (p:Pool) RETURN sum(p.net_saving) AS n")[0]["n"]
    py_net = sum(net_value(g, sellers, market, pool_cost) for g in groups)
    assert abs(g_net - py_net) < 1e-4, (g_net, py_net)
    vol = query("MATCH (p:Pool) RETURN sum(p.volume) AS v")[0]["v"]
    assert vol == sum(sellers[s]["orders"] for g in groups for s in g), "volume not conserved"
    print(f"validated: {len(lanes)} lane prices and total net saving match the Python model (₹{g_net:,.0f}/month)")

def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--radius", type=float, default=40.0, help="max pickup distance (km) between any two pool members")
    ap.add_argument("--pool-cost", type=float, default=2000.0, help="fixed INR/month to run a pool (pickup coordination)")
    a = ap.parse_args()
    couriers, dests, sellers, near = load()
    market = Market(couriers)
    groups = discover_pools(sellers, near, market, a.radius, a.pool_cost)
    write_pools(groups, sellers, a.pool_cost, market)
    validate(groups, sellers, market, a.pool_cost)

    # --- strategy comparison (same orders, same rate cards) ---
    hubs = group_by(sellers, "hub")
    def far_share(gs):
        pairs = far = 0
        for g in gs:
            for i, x in enumerate(g):
                for y in g[i + 1:]:
                    pairs += 1; far += near.get((x, y), 1e9) > a.radius
        return 100 * far / pairs if pairs else 0.0
    strategies = [
        dict(name="Solo (today)", **evaluate([], sellers, market, a.pool_cost), note="each seller on its own lane volume"),
        dict(name="Pool by exact pickup zone", **evaluate(group_by(sellers, "zone"), sellers, market, a.pool_cost),
             note="same zone only; feasible but too small to reach tiers"),
        dict(name="Fixed city hubs (infeasible)", **evaluate(hubs, sellers, market, a.pool_cost),
             note=f"ignores distance: {far_share(hubs):.0f}% of member pairs are >{a.radius:.0f} km apart; an upper bound, not a plan"),
        dict(name="Graph-discovered pools", **evaluate(groups, sellers, market, a.pool_cost),
             note=f"every member pair within {a.radius:.0f} km, found over the NEAR graph"),
    ]
    sens = []
    for R in (20, 40, 80):
        for sc in (0.5, 0.75, 1.0):
            m2 = Market(couriers, sc)
            e = evaluate(discover_pools(sellers, near, m2, R, a.pool_cost), sellers, m2, a.pool_cost)
            sens.append(dict(radius=R, tier_scale=sc, pct=e["pct"], pools=e["pools"]))
    cost_sens = []
    for c in (0, 2000, 10000, 25000):
        e = evaluate(discover_pools(sellers, near, market, a.radius, c), sellers, market, c)
        cost_sens.append(dict(pool_cost=c, pct=e["pct"], pools=e["pools"]))

    # --- what-if: solo sellers who could join each pool, ranked by marginal net saving ---
    pooled = {s for g in groups for s in g}
    ids = {sorted(g)[0]: g for g in groups}
    pool_ids = {r["p"]: r["id"] for r in query("MATCH (s:Seller)-[:MEMBER_OF]->(p:Pool) RETURN s.id AS p, p.id AS id")}
    recruit = {}
    for g in groups:
        base = net_value(g, sellers, market, a.pool_cost); cand = []
        for s in sellers:
            if s in pooled or not all(near.get((s, m), 1e9) <= a.radius for m in g): continue
            gain = net_value(g + [s], sellers, market, a.pool_cost) - base
            if gain > 0: cand.append((round(gain), s, sellers[s]["orders"]))
        recruit[pool_ids[g[0]]] = [dict(seller=s, orders=o, gain=gn) for gn, s, o in sorted(cand, reverse=True)[:3]]

    out = dict(params=dict(radius_km=a.radius, pool_cost=a.pool_cost, retail=market.retail),
               strategies=strategies, sensitivity=sens, cost_sensitivity=cost_sens, recruit=recruit,
               couriers={n: v for n, v in couriers.items()}, dests=dests,
               solo_sellers=len(sellers) - len(pooled), sellers=len(sellers))
    with open(os.path.join(ROOT, "data", "results.json"), "w") as f: json.dump(out, f, indent=1)
    print(f"\n{out['sellers']} sellers, {sum(s['orders'] for s in sellers.values()):,} orders/month; "
          f"{len(groups)} pools, {out['solo_sellers']} sellers stay solo (nearby volume too thin to reach a tier and cover the pool cost)\n")
    print(f"{'strategy':32} {'avg ₹/shipment':>15} {'saved':>7}   note")
    for s in strategies:
        print(f"{s['name']:32} {s['avg']:15.2f} {s['pct']:6.1f}%   {s['note']}")
    print("\nSensitivity (graph pools, % saved) — rows: pickup radius km; cols: share of the assumed tier discounts")
    print("  radius  " + "  ".join(f"{sc:>6.0%}" for sc in (0.5, 0.75, 1.0)))
    for R in (20, 40, 80):
        print(f"  {R:>4} km " + "  ".join(f"{[x for x in sens if x['radius']==R and x['tier_scale']==sc][0]['pct']:6.1f}" for sc in (0.5, 0.75, 1.0)))
    print("Pool cost sensitivity:", ", ".join(f"₹{c['pool_cost']:,}/pool → {c['pct']:.1f}% ({c['pools']} pools)" for c in cost_sens))

if __name__ == "__main__":
    main()
