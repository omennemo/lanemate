# LaneMate

Small sellers can't reach courier volume discounts alone. LaneMate uses a Relate graph to find which sellers can realistically ship together, and prices what their combined volume unlocks.

**Live demo: https://omennemo.github.io/lanemate/** (Relate runs inside your browser tab as WebAssembly; nothing is sent to a server. First load downloads about 3 MB and takes a few seconds.)

## Use case

Sellers shipping 50–200 orders a month pay retail courier rates, while couriers discount **per lane** by monthly volume (in our illustrative rate cards: about 40–45% off at 1,000+ shipments to one destination). No small seller gets near those tiers, and nobody pools them.

A pool only works if its sellers' pickups are close enough for one courier run, and it only pays if their combined volume per destination crosses a tier. Both are relationship questions:

```
(Seller)-[:PICKS_UP_FROM]->(Zone)-[:IN_HUB]->(Hub)
(Seller)-[:NEAR {km}]-(Seller)                       // spatial affinity, from point.distance, up to 80 km
(Seller)-[:SHIPS_ON {orders}]->(Dest)
(Courier)-[:HAS_TIER]->(Tier {from_orders, discount})
(Seller)-[:MEMBER_OF]->(Pool)-[:SHIPS_TO {volume, courier, rate, discount}]->(Dest)   // written by pool.py
```

**Pool discovery.** Pools are not hand-defined. `pool.py` merges sellers over the `NEAR` graph, and two pools can merge only if *every* pair of their sellers is within the radius (40 km by default), so one pickup run stays feasible. Pool lane volumes (`SHIPS_TO`), the courier tier each lane reaches, and every seller's saving are then computed **in Cypher** over the `Tier` nodes. The Python model independently re-prices every lane and the run fails if the graph disagrees.

## Results (synthetic data: 400 sellers, 49,945 orders/month)

| Strategy | Avg ₹/shipment | Saved vs solo | Notes |
|---|---|---|---|
| Solo (today) | 78.00 | – | |
| Pool by exact pickup zone | 72.92 | 6.5% | feasible, but too small to reach tiers |
| Fixed city hubs | 53.61 | 31.3% | **infeasible upper bound**: ignores distance, 32% of pooled seller pairs are >40 km apart (Pune with Mumbai, Siliguri with Kolkata) |
| **Graph-discovered pools** | **64.44** | **17.4%** | 11 pools, every member pair within 40 km; 43 sellers stay solo |

Read the 17.4% as a *range*, not a promise. It depends on assumptions we invented: it moves from **2.3% to 21.9%** across pickup radius (20–80 km) and how much of the tier discounts couriers really grant (50–100%), and from 18.0% to 13.1% as the fixed pool cost goes from ₹0 to ₹25,000 a month. Both tables are in `report.html`. Courier rate cards, pool cost and seller data are **all synthetic**; no real rate cards were used.

## How it uses Relate

- **Mode: single file** (`data/pool.rl`).
- **Why this mode:** judges can clone the repo and inspect the exact graph the demo ran on: one file, no server, no config.
- **What the graph does:** stores sellers, zones, couriers and tiers; computes spatial affinity (`point.distance`) into `NEAR` edges; aggregates pool lane volumes; prices tiers; and holds the result (`Pool`, `MEMBER_OF`, `SHIPS_TO`) for inspection. Pool *discovery* (the merge loop) runs in Python over query results, and the Cypher pricing is cross-checked against it.

## Setup and run

Prerequisites: `python3` (standard library only) and the Relate CLI. Node is **not** needed to run the app (the built React UI is committed in `ui/dist`).

```bash
curl -sSfL https://relatedb.ai/install.sh | bash
relate --version

python3 src/gen.py      # synthetic sellers + rate cards + NEAR edges -> data/pool.rl   (~6 s)
python3 src/pool.py     # discover pools, price them in Cypher, validate, print comparison (~10 s)
python3 src/app.py      # the LaneMate app -> http://127.0.0.1:8000
```

`data/pool.rl` is already committed, so you can skip the first two commands and go straight to `python3 src/app.py`.

### The app (React + a small Python API over the Relate store)

- **Controls:** max pickup distance, pool running cost, and how much of the courier tier discounts are actually granted. Pools are re-discovered live over the `NEAR` graph as you move them.
- **Graph:** every dot is a seller, every ring a pool (thicker = bigger discount). Click a pool for its lanes, tiers and "orders needed for the next tier"; click a seller for its before/after rate per destination.
- **What if…?** Each pool lists solo sellers who could join and what the pool would gain.
- **Save to Relate:** persists the pools you are looking at into `data/pool.rl` (with a confirmation). The pricing is recomputed in Cypher and checked against the model before it is accepted.
- **Cypher tab:** a read-only console on the saved store, with example queries.

To change the UI: `cd ui && npm install && npm run dev` (proxies `/api` to `python3 src/app.py`), then `npm run build` to refresh `ui/dist`.
The API binds to `127.0.0.1` only, and write endpoints require a custom header, so another website cannot trigger them.
`python3 src/report.py` still writes a static, offline `report.html` of the default run.

Runs are seeded and reproduce identical results. Options: `gen.py --sellers N --seed S`, `pool.py --radius KM --pool-cost INR`.

Prefer the terminal? [`queries.cypher`](queries.cypher) has 8 queries (pools, one pool's lanes, one seller's view, why sellers stay solo, tier pricing, what-if). For example:

```bash
relate query --database data/pool.rl "MATCH (p:Pool) RETURN p.id, p.name, p.size, p.volume, round(p.net_saving) ORDER BY p.volume DESC"
```

### The browser demo (GitHub Pages)

The live demo is the same React app with a different backend, chosen at build time (`VITE_BACKEND=wasm`):

- **Relate in the tab.** `@relate/relate-wasm` runs in a Web Worker. It rebuilds the graph from `ui/public/seed.json` (exported from `data/pool.rl` by `src/export_seed.py`), computes the `NEAR` edges with `point.distance`, and prices pools with the same Cypher as `pool.py`. The Cypher console and "Save" talk to that in-tab store.
- **Pool search ported to JavaScript** (`ui/src/engine/core.js`), mirroring the Python's arithmetic order and tie-breaking.
- **Parity is tested, not assumed.** `cd ui && npm test` runs the real WASM engine and checks it reproduces the Python results for 11 settings (`ui/test/reference.json`, from `src/export_reference.py`), plus five Cypher probes against the CLI store. CI runs this before every deploy (`.github/workflows/pages.yml`).
- **Differences from the local app:** the in-tab store is per visit and not persisted; the committed `data/pool.rl` remains the inspectable store.

## Where the data lives

`data/pool.rl` is the persistent Relate store, committed to this repo. `data/results.json` is the strategy comparison and sensitivity output that `report.html` reads. The app computes everything live from the store's graph data.

## Limits

- All inputs are synthetic and the savings depend on assumed tiers; see the sensitivity tables.
- Pool discovery is a greedy heuristic, not an optimal partition.
- Pool members are priced at the pool's lane rate with no fairness or cost-splitting model beyond an equal share of the fixed pool cost.
