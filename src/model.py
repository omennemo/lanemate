"""Pricing model + pool discovery over the Relate graph.

Pool discovery = agglomerative merging over the NEAR (pickup-proximity) graph:
  * two pools may merge only if EVERY pair of their sellers is within `radius_km`
    (complete linkage -> one courier pickup run stays feasible);
  * merges are ordered by gain in a *smoothed* volume-discount curve (interpolated
    between tier thresholds), because a hard tier step gives a greedy search nothing
    to climb;
  * final value is always scored with the real step tiers, and pools that don't clear
    the fixed pool cost are dissolved back to solo sellers.
"""
import heapq
from functools import lru_cache
from relate_cli import query

class Market:
    def __init__(self, couriers, scale=1.0):
        """couriers: {name: {"base": float, "tiers": [(min_orders, discount), ...]}}"""
        self.c = {n: dict(base=v["base"], tiers=[(m, d * scale) for m, d in v["tiers"]]) for n, v in couriers.items()}
        self.retail = min(v["base"] for v in self.c.values())
        self.rate = lru_cache(maxsize=None)(self._rate)
        self.smooth = lru_cache(maxsize=None)(self._smooth)

    @staticmethod
    def _disc(tiers, vol):
        d = 0.0
        for m, x in tiers:
            if vol >= m: d = x
        return d

    def _rate(self, vol):
        """(rate, courier, discount): cheapest courier at this lane volume (step tiers)."""
        return min((v["base"] * (1 - self._disc(v["tiers"], vol)), n, self._disc(v["tiers"], vol))
                   for n, v in self.c.items())

    def _smooth(self, vol):
        """Piecewise-linear discount curve (0 at 0 orders, through each tier point), for guidance only."""
        best = self.retail
        for v in self.c.values():
            pts = [(0, 0.0)] + [(m, d) for m, d in v["tiers"] if m > 0]
            d = pts[-1][1]
            for (m0, d0), (m1, d1) in zip(pts, pts[1:]):
                if vol <= m1:
                    d = d0 + (d1 - d0) * (vol - m0) / (m1 - m0); break
            best = min(best, v["base"] * (1 - d))
        return best

    def next_tier(self, vol):
        """(orders still needed, discount there, courier) for the nearest higher tier, or None."""
        opts = [(m - vol, d, n) for n, v in self.c.items() for m, d in v["tiers"]
                if m > vol and d > self._disc(v["tiers"], vol) and d > self.rate(vol)[2]]
        return min(opts) if opts else None

    def gross(self, vec, step=True):
        f = (lambda v: self.rate(v)[0]) if step else self.smooth
        return sum(v * (self.retail - f(v)) for v in vec if v > 0)

def load():
    rows = query("MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) RETURN c.name AS n, c.base AS base, "
                 "t.from_orders AS m, t.discount AS d ORDER BY n, m")
    couriers = {}
    for r in rows:
        couriers.setdefault(r["n"], dict(base=r["base"], tiers=[]))["tiers"].append((r["m"], r["d"]))
    dests = [r["d"] for r in query("MATCH (d:Dest) RETURN d.name AS d ORDER BY d")]
    di = {d: i for i, d in enumerate(dests)}
    sellers = {r["id"]: dict(r) for r in query(
        "MATCH (s:Seller)-[:PICKS_UP_FROM]->(z:Zone)-[:IN_HUB]->(h:Hub) "
        "RETURN s.id AS id, s.orders AS orders, z.name AS zone, h.name AS hub, s.category AS cat ORDER BY id")}
    for s in sellers.values(): s["vec"] = [0] * len(dests)
    for r in query("MATCH (s:Seller)-[x:SHIPS_ON]->(d:Dest) RETURN s.id AS s, d.name AS d, x.orders AS n"):
        sellers[r["s"]]["vec"][di[r["d"]]] = r["n"]
    near = {}
    for r in query("MATCH (a:Seller)-[r:NEAR]->(b:Seller) RETURN a.id AS a, b.id AS b, r.km AS km"):
        near[(r["a"], r["b"])] = near[(r["b"], r["a"])] = r["km"]
    return couriers, dests, sellers, near

def vsum(members, sellers):
    n = len(next(iter(sellers.values()))["vec"])
    out = [0] * n
    for m in members:
        for i, v in enumerate(sellers[m]["vec"]): out[i] += v
    return out

def net_value(members, sellers, market, pool_cost):
    """Step-tier saving of a pool net of its fixed cost (0 for a solo seller)."""
    if len(members) < 2: return 0.0
    return market.gross(vsum(members, sellers)) - pool_cost

def discover_pools(sellers, near, market, radius_km, pool_cost):
    """Agglomerative complete-linkage merging over NEAR edges. Returns a list of member-id lists."""
    pools, ver, nxt = {}, {}, 0
    for sid, s in sellers.items():
        pools[nxt] = dict(m=[sid], vec=list(s["vec"])); ver[nxt] = 0; nxt += 1
    sid2p = {next(iter(p["m"])): k for k, p in pools.items()}
    compat = {k: set() for k in pools}
    for (a, b), km in near.items():
        if km <= radius_km: compat[sid2p[a]].add(sid2p[b])
    def gain(a, b):
        va = [x + y for x, y in zip(pools[a]["vec"], pools[b]["vec"])]
        return market.gross(va, False) - market.gross(pools[a]["vec"], False) - market.gross(pools[b]["vec"], False)
    heap = [(-gain(a, b), a, b, 0, 0) for a in pools for b in compat[a] if a < b]
    heapq.heapify(heap)
    while heap:
        g, a, b, va, vb = heapq.heappop(heap)
        if -g <= 1e-9: break
        if a not in pools or b not in pools or ver[a] != va or ver[b] != vb: continue
        c, nxt = nxt, nxt + 1
        pools[c] = dict(m=pools[a]["m"] + pools[b]["m"], vec=[x + y for x, y in zip(pools[a]["vec"], pools[b]["vec"])])
        ver[c] = 0
        compat[c] = (compat[a] & compat[b]) - {a, b}
        for d in compat[c]:
            compat[d].add(c)
            heapq.heappush(heap, (-gain(c, d), min(c, d), max(c, d), ver[min(c, d)], ver[max(c, d)]))
        for k in (a, b):  # drop the merged pools from every neighbour's compat set
            for d in compat[k]: compat[d].discard(k)
            del pools[k], compat[k]
    # dissolve pools that don't clear the fixed pool cost (scored with REAL step tiers)
    return [p["m"] for p in pools.values() if len(p["m"]) >= 2 and net_value(p["m"], sellers, market, pool_cost) > 0]

def evaluate(groups, sellers, market, pool_cost):
    """Total net saving (INR/month) and average INR/shipment for a set of pools; others ship solo."""
    orders = sum(s["orders"] for s in sellers.values())
    saved = sum(max(0.0, net_value(g, sellers, market, pool_cost)) for g in groups)
    # solo sellers are priced on their own lane volumes (normally below every tier)
    solo = {s for s in sellers} - {m for g in groups if net_value(g, sellers, market, pool_cost) > 0 for m in g}
    saved += sum(market.gross(sellers[s]["vec"]) for s in solo)
    return dict(saved=saved, orders=orders, avg=market.retail - saved / orders,
                pct=100 * saved / (orders * market.retail),
                pools=sum(1 for g in groups if net_value(g, sellers, market, pool_cost) > 0))

def group_by(sellers, key):
    d = {}
    for sid, s in sellers.items(): d.setdefault(s[key], []).append(sid)
    return list(d.values())
