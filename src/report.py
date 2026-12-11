"""Render a self-contained HTML report (no dependencies, works offline) straight from the Relate store.

Usage: python3 src/report.py   ->  report.html
"""
import json, os
from relate_cli import query, ROOT
from model import Market

def main():
    res = json.load(open(os.path.join(ROOT, "data", "results.json")))
    market = Market({n: dict(base=v["base"], tiers=[tuple(t) for t in v["tiers"]]) for n, v in res["couriers"].items()})
    pools = {p["id"]: dict(p, lanes=[]) for p in query(
        "MATCH (p:Pool) RETURN p.id AS id, p.name AS name, p.size AS size, p.volume AS volume, "
        "p.gross_saving AS gross, p.net_saving AS net, p.cost AS cost ORDER BY id")}
    for l in query("MATCH (p:Pool)-[st:SHIPS_TO]->(d:Dest) RETURN p.id AS p, d.name AS d, st.volume AS v, "
                   "st.courier AS c, st.rate AS r, st.discount AS disc ORDER BY p, v DESC"):
        nt = market.next_tier(l["v"])
        pools[l["p"]]["lanes"].append(dict(dest=l["d"], vol=l["v"], courier=l["c"], rate=l["r"], disc=l["disc"],
                                           need=nt[0] if nt else None, next_disc=nt[1] if nt else None))
    sellers = query("MATCH (s:Seller)-[:PICKS_UP_FROM]->(z:Zone)-[:IN_HUB]->(h:Hub) "
                    "RETURN s.id AS id, s.orders AS orders, z.name AS zone, h.name AS hub, s.pool AS pool, "
                    "s.saving_inr AS save, s.category AS cat ORDER BY id")
    for s in sellers: s["lanes"] = {}
    by = {s["id"]: s for s in sellers}
    for r in query("MATCH (s:Seller)-[x:SHIPS_ON]->(d:Dest) RETURN s.id AS s, d.name AS d, x.orders AS n"):
        by[r["s"]]["lanes"][r["d"]] = r["n"]
    data = dict(res=res, pools=list(pools.values()), sellers=sellers)
    html = open(os.path.join(ROOT, "src", "report_template.html")).read().replace("/*DATA*/null", json.dumps(data))
    out = os.path.join(ROOT, "report.html")
    open(out, "w").write(html)
    print(f"wrote {out} ({len(html)//1024} KB)")

if __name__ == "__main__":
    main()
