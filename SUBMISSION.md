# LaneMate: Project Story

> Paste-ready text for the Devpost "Project Story" field (Markdown with LaTeX).
> Numbers come from the default run (seed 7). If you change the dataset or seed, re-run `python3 src/pool.py` and update them.

## Try it

- **Live demo:** https://omennemo.github.io/lanemate/ (Relate runs in your browser via WebAssembly)
- **Code:** https://github.com/omennemo/lanemate

## Elevator pitch (181 characters)

Small sellers can't get courier bulk discounts alone. LaneMate uses a Relate graph to pool nearby sellers into shared lanes that reach discount tiers: 17.4% saved on synthetic data.

---

## Inspiration

Small online sellers shipping 50–200 orders a month pay retail courier rates, while sellers with 1,000+ shipments get roughly 40–50% off. The obvious fix is to aggregate small sellers. But a courier discount applies to a *lane* (pickup area → destination), and sellers only help each other if they are physically close enough to share one pickup run and ship to the same places. That is a question about relationships, so we modelled it as a graph.

## What it does

LaneMate finds which small sellers can realistically ship together and prices what their combined volume unlocks. Pools are **discovered**, not hand-drawn. You can move three assumptions (max pickup distance, pool running cost, and how much of the courier's tier discounts is actually granted) and watch the pools, rates and savings recompute. Click a pool to see its lanes and how many orders it needs for the next discount tier, or a solo seller to see why they ship alone.

On our synthetic data (400 sellers, 49,945 orders/month), the average rate falls from ₹78.00 to ₹64.44 per shipment, a **17.4%** saving.

## How we built it

**Graph model (Relate, single `.rl` file):**

```
(Seller)-[:PICKS_UP_FROM]->(Zone)-[:IN_HUB]->(Hub)
(Seller)-[:NEAR {km}]-(Seller)              // from point.distance
(Seller)-[:SHIPS_ON {orders}]->(Dest)
(Courier)-[:HAS_TIER]->(Tier)
(Seller)-[:MEMBER_OF]->(Pool)-[:SHIPS_TO]->(Dest)
```

A pool's volume to destination $d$ is $V_d = \sum_{s \in P} n_{s,d}$, and each lane is priced at the cheapest courier tier that $V_d$ reaches:

$$r_d(V_d) = \min_{c}\; b_c\,\bigl(1 - \delta_c(V_d)\bigr)$$

where $b_c$ is courier $c$'s base rate and $\delta_c$ is its step discount. The value of a pool is

$$\text{net}(P) = \sum_{d} V_d \,\bigl(r_0 - r_d(V_d)\bigr) - K,$$

with $r_0$ the retail rate and $K$ a fixed monthly pool cost. Pools that can't cover $K$ dissolve back to solo sellers.

**Discovery:** agglomerative merging over the `NEAR` graph with *complete linkage*. Two pools merge only if **every** pair of members is within the radius (40 km by default), so one pickup run stays feasible. Lane volumes, tier pricing and every seller's saving are computed in **Cypher**, and an independent Python model re-prices all 110 lanes. The run fails if they disagree.

**App:** a React + Vite UI with a canvas graph, live controls, a what-if panel and a read-only Cypher console. "Save to Relate" persists the pools you are looking at. It runs two ways: locally over a small Python API serving the committed `data/pool.rl`, or as the live demo, where **Relate itself runs in the browser** (`@relate/relate-wasm` in a Web Worker). We ported the pool search to JavaScript and wrote a parity test that checks it reproduces the Python results exactly for 11 settings, and that the in-browser store answers Cypher the same as the CLI store. CI runs that test before every deploy.

## Challenges we ran into

- **Greedy search had nothing to climb.** A hard tier step means merging two small sellers gains exactly zero, so the search never started. We guided the merges with a smoothed, interpolated discount curve and scored the result with the real steps.
- **Our first headline was too good.** Pooling by fixed city hubs "saved" 31%, but that ignores distance: 32% of pooled seller pairs were more than 40 km apart (Pune with Mumbai, Siliguri with Kolkata). We now show it as an infeasible upper bound, and the honest figure is 17.4%.
- **Two engines, one answer.** Porting to the browser exposed bugs that only a parity test would find: Python 3.12+ sums floats with compensation (so a naive JS sum can flip a near-tie in the merge order), and a pool cost passed as JSON `2000` became an integer in Cypher, so `2000 / 88` silently truncated to 22. Both are fixed and now guarded by the test.
- **A bug our own validation caught.** Saving with the tier-discount slider below 100% failed because the graph priced lanes at full discounts while the model used scaled ones. We fixed it by applying the scale in the Cypher pricing as well, and made Save send the exact parameters on screen.

## What we learned

- Spatial constraints, not just volume, decide which pools are real. Distance is what separates a plausible pool from a spreadsheet trick.
- Computing the same number twice, in the graph and independently, caught a real bug.
- Report a range, not a point. The saving moves from **2.3% to 21.9%** across pickup radius (20–80 km) and tier generosity (50–100%), and from 18.0% to 13.1% as pool cost goes from ₹0 to ₹25,000 a month.

## Limitations

All data is **synthetic**, and the courier rate cards and pool cost are **illustrative assumptions**, not real quotes. Pool discovery is a greedy heuristic, not an optimal partition. 43 of 400 sellers stay solo because nearby volume is too thin. There is no fairness or cost-splitting model beyond an equal share of the pool cost, and nothing here has been validated with real sellers or couriers.

## What's next

Test with real courier rate cards and seller data, add a fair cost-sharing model, and replace the greedy merge with a better partitioning method.
