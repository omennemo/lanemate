"""LaneMate web app: a small JSON API over the Relate store, plus the built React UI (ui/dist).

Usage: python3 src/app.py [--port 8000]      then open http://127.0.0.1:8000

  GET  /api/init     static data: sellers, destinations, retail rate, what is stored in Relate
  GET  /api/state    discover pools for ?radius=&cost=&scale= (computed live from the graph data)
  POST /api/cypher   run a READ-ONLY Cypher query against data/pool.rl
  POST /api/commit   write the last computed pools back into the Relate store (validated)

Binds to 127.0.0.1 only. POST endpoints require an `X-LaneMate: 1` header, which a cross-site
page cannot send without a CORS preflight that this server never answers.
"""
import argparse, json, mimetypes, os, re, threading, time
from http.server import ThreadingHTTPServer, BaseHTTPRequestHandler
from urllib.parse import urlparse, parse_qs
from collections import Counter

from relate_cli import query, ROOT
from model import Market, load, discover_pools, evaluate, group_by, net_value, vsum
import pool as poolmod

DIST = os.path.join(ROOT, "ui", "dist")
LOCK = threading.Lock()  # one relate process at a time: the store allows a single writer
COURIERS, DESTS, SELLERS, NEAR = load()
CACHE = {}               # (radius, cost, scale) -> (state, groups); discovery is deterministic

WRITE_WORDS = re.compile(r"\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD|FOREACH|INSERT|IMPORT|GRANT|DENY|REVOKE|START|STOP)\b", re.I)
SAFE_CALL = re.compile(r"\bCALL\s+(db\.(schema|labels|relationshipTypes|propertyKeys)\b|\(|\{)", re.I)

def stored():
    r = query("MATCH (p:Pool) RETURN count(p) AS pools, sum(p.net_saving) AS net")[0]
    return dict(pools=r["pools"], net=r["net"] or 0)

def far_share(groups, radius):
    pairs = far = 0
    for g in groups:
        for i, x in enumerate(g):
            for y in g[i + 1:]:
                pairs += 1; far += NEAR.get((x, y), 1e9) > radius
    return 100 * far / pairs if pairs else 0.0

def build_state(radius, cost, scale):
    key = (radius, cost, scale)
    if key in CACHE: return CACHE[key][0]
    t0 = time.time()
    market = Market(COURIERS, scale)
    groups = sorted(discover_pools(SELLERS, NEAR, market, radius, cost), key=lambda g: (-len(g), sorted(g)[0]))
    pools, assign, pooled = [], {}, set()
    for i, g in enumerate(groups, 1):
        pid = f"P{i:02d}"
        vec = vsum(g, SELLERS)
        lanes, rates = [], {}
        for di, dest in enumerate(DESTS):
            v = vec[di]
            if not v: continue
            rate, courier, disc = market.rate(v)
            nt = market.next_tier(v)
            rates[di] = rate
            lanes.append(dict(dest=dest, vol=v, courier=courier, rate=rate, disc=disc,
                              need=nt[0] if nt else None, next_disc=nt[1] if nt else None))
        lanes.sort(key=lambda l: -l["vol"])
        gross = sum(l["vol"] * (market.retail - l["rate"]) for l in lanes)
        zone, _ = Counter(SELLERS[s]["zone"] for s in g).most_common(1)[0]
        nz = len({SELLERS[s]["zone"] for s in g})
        hub, _ = Counter(SELLERS[s]["hub"] for s in g).most_common(1)[0]
        pools.append(dict(id=pid, name=zone + (f" +{nz-1} zones" if nz > 1 else ""), hub=hub, size=len(g),
                          volume=sum(vec), gross=gross, net=gross - cost, cost=cost, lanes=lanes, members=sorted(g)))
        for s in g:
            sv = sum(n * (market.retail - rates[di]) for di, n in enumerate(SELLERS[s]["vec"]) if n)
            assign[s] = [pid, sv - cost / len(g)]
        pooled |= set(g)
    # what-if: solo sellers within the radius of every member, ranked by marginal net saving
    for p, g in zip(pools, groups):
        base = net_value(g, SELLERS, market, cost); cand = []
        for s in SELLERS:
            if s in pooled or not all(NEAR.get((s, m), 1e9) <= radius for m in g): continue
            gain = net_value(g + [s], SELLERS, market, cost) - base
            if gain > 0: cand.append((round(gain), s, SELLERS[s]["orders"]))
        p["recruit"] = [dict(seller=s, orders=o, gain=gn) for gn, s, o in sorted(cand, reverse=True)[:3]]
    hubs = group_by(SELLERS, "hub")
    strategies = [
        dict(name="Solo (today)", note="each seller on its own lane volume", **evaluate([], SELLERS, market, cost)),
        dict(name="Pool by exact pickup zone", note="feasible, but too small to reach tiers",
             **evaluate(group_by(SELLERS, "zone"), SELLERS, market, cost)),
        dict(name="Fixed city hubs (infeasible)",
             note=f"ignores distance: {far_share(hubs, radius):.0f}% of member pairs are >{radius:.0f} km apart; an upper bound, not a plan",
             **evaluate(hubs, SELLERS, market, cost)),
        dict(name="Graph-discovered pools", note=f"every member pair within {radius:.0f} km, found over the NEAR graph",
             **evaluate(groups, SELLERS, market, cost)),
    ]
    state = dict(params=dict(radius=radius, cost=cost, scale=scale), strategies=strategies, pools=pools,
                 assign=assign, solo=len(SELLERS) - len(pooled), ms=round((time.time() - t0) * 1000))
    if len(CACHE) >= 64: CACHE.pop(next(iter(CACHE)))
    CACHE[key] = (state, groups)
    return state

def clamp(q):
    """Parse and bound radius/cost/scale (from a query string or a JSON body)."""
    get = lambda k, d: float((q.get(k, [d]) if isinstance(q.get(k), list) or k not in q else [q[k]])[0])
    return (min(80.0, max(5.0, get("radius", 40))), min(100000.0, max(0.0, get("cost", 2000))),
            min(1.0, max(0.25, get("scale", 1))))

def run_cypher(q):
    q = q.strip().rstrip(";").strip()
    if not q: raise ValueError("empty query")
    if ";" in q: raise ValueError("one statement at a time")
    if WRITE_WORDS.search(q): raise ValueError("read-only console: write clauses are not allowed")
    if re.search(r"\bCALL\b", q, re.I) and not SAFE_CALL.search(q):
        raise ValueError("only CALL db.schema.*, db.labels, db.relationshipTypes, db.propertyKeys and CALL { } / CALL (x) { } are allowed")
    rows = query(q, max_rows=101, timeout="10s")
    trunc = bool(rows and "rowCap" in rows[-1])
    rows = [r for r in rows if "rowCap" not in r][:100]
    cols = list(rows[0].keys()) if rows else []
    return dict(columns=cols, rows=[[r.get(c) for c in cols] for r in rows], truncated=trunc)

class Handler(BaseHTTPRequestHandler):
    def log_message(self, *a): pass

    def send(self, code, body, ctype="application/json"):
        data = body if isinstance(body, bytes) else json.dumps(body).encode()
        self.send_response(code); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(data))); self.send_header("Cache-Control", "no-store")
        self.end_headers(); self.wfile.write(data)

    def guard(self):
        host = (self.headers.get("Host") or "").split(":")[0]
        if host not in ("127.0.0.1", "localhost"): self.send(403, {"error": "bad host"}); return False
        return True

    def do_GET(self):
        if not self.guard(): return
        u = urlparse(self.path)
        try:
            if u.path == "/api/init":
                with LOCK: st = stored()
                return self.send(200, dict(dests=DESTS, retail=min(c["base"] for c in COURIERS.values()), stored=st,
                    sellers=[dict(id=s["id"], orders=s["orders"], zone=s["zone"], hub=s["hub"], cat=s["cat"],
                                  lanes={DESTS[i]: n for i, n in enumerate(s["vec"]) if n}) for s in SELLERS.values()]))
            if u.path == "/api/state":
                with LOCK: return self.send(200, build_state(*clamp(parse_qs(u.query))))
            return self.static(u.path)
        except Exception as e:
            self.send(500, {"error": str(e)})

    def do_POST(self):
        if not self.guard(): return
        if self.headers.get("X-LaneMate") != "1": return self.send(403, {"error": "missing X-LaneMate header"})
        u = urlparse(self.path)
        try:
            n = int(self.headers.get("Content-Length") or 0)
            body = json.loads(self.rfile.read(n) or b"{}") if n < 100_000 else {}
            if u.path == "/api/cypher":
                with LOCK: return self.send(200, run_cypher(str(body.get("q", ""))))
            if u.path == "/api/commit":
                radius, cost, scale = clamp(body)   # the exact parameters the user is looking at
                with LOCK:
                    build_state(radius, cost, scale)
                    groups = CACHE[(radius, cost, scale)][1]
                    market = Market(COURIERS, scale)
                    poolmod.write_pools(groups, SELLERS, cost, market, scale)
                    poolmod.validate(groups, SELLERS, market, cost)
                    return self.send(200, stored())
            self.send(404, {"error": "not found"})
        except ValueError as e:
            self.send(400, {"error": str(e)})
        except Exception as e:
            self.send(500, {"error": str(e)})

    def static(self, path):
        if not os.path.isdir(DIST):
            return self.send(503, b"UI not built. Run: cd ui && npm install && npm run build  (or use `npm run dev`)", "text/plain")
        rel = os.path.normpath(path.lstrip("/") or "index.html")
        full = os.path.join(DIST, rel)
        if rel.startswith("..") or not os.path.isfile(full): full = os.path.join(DIST, "index.html")  # SPA fallback
        with open(full, "rb") as f: data = f.read()
        self.send(200, data, mimetypes.guess_type(full)[0] or "application/octet-stream")

def main():
    ap = argparse.ArgumentParser(); ap.add_argument("--port", type=int, default=8000)
    a = ap.parse_args()
    srv = ThreadingHTTPServer(("127.0.0.1", a.port), Handler)
    print(f"LaneMate on http://127.0.0.1:{a.port}  (store: data/pool.rl, {len(SELLERS)} sellers)  Ctrl+C to stop")
    try: srv.serve_forever()
    except KeyboardInterrupt: pass

if __name__ == "__main__":
    main()
