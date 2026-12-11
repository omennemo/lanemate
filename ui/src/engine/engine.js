// Relate-facing half of the in-browser backend: builds the LaneMate graph inside @relate/relate-wasm,
// computes the NEAR edges with point.distance, and runs the same Cypher as src/pool.py to write and
// price pools. Discovery itself is core.js. `db` is a RelateDb (browser worker or Node).
import { Market, buildState, netValue } from "./core.js";

const WRITE_WORDS = /\b(CREATE|MERGE|DELETE|DETACH|SET|REMOVE|DROP|LOAD|FOREACH|INSERT|IMPORT|GRANT|DENY|REVOKE|START|STOP)\b/i;
const SAFE_CALL = /\bCALL\s+(db\.(schema|labels|relationshipTypes|propertyKeys)\b|\(|\{)/i;
const MAX_NEAR_KM = 80;
const DEFAULTS = { radius: 40, cost: 2000, scale: 1 };

export async function createEngine(db, seed, progress = () => {}) {
  const exec = (q, params) => {
    const r = JSON.parse(db.execute(q, params ? JSON.stringify(params) : null));
    if (r.error) throw new Error(r.error);
    return r;
  };
  const batched = (q, rows, size = 500) => { for (let i = 0; i < rows.length; i += size) exec(q, { rows: rows.slice(i, i + size) }); };
  const tick = () => new Promise((r) => setTimeout(r, 0)); // let progress messages flush

  // ---- 1. build the graph (same statements as src/gen.py) ----
  progress("Building the graph in Relate (WebAssembly)…"); await tick();
  const hubs = [...new Set(seed.zones.map((z) => z.hub))];
  batched("UNWIND $rows AS r CREATE (:Hub {name:r.name})", hubs.map((name) => ({ name })));
  batched("UNWIND $rows AS r MATCH (h:Hub {name:r.hub}) CREATE (:Zone {name:r.name, loc:point({latitude:r.lat, longitude:r.lon})})-[:IN_HUB]->(h)", seed.zones);
  batched("UNWIND $rows AS r CREATE (:Dest {name:r.name})", seed.dests.map((name) => ({ name })));
  for (const c of seed.couriers)
    exec("CREATE (c:Courier {name:$n, base:$b}) WITH c UNWIND $tiers AS t CREATE (c)-[:HAS_TIER]->(:Tier {from_orders:t.m, discount:t.d})",
      { n: c.name, b: c.base, tiers: c.tiers.map(([m, d]) => ({ m, d })) });
  batched("UNWIND $rows AS r MATCH (z:Zone {name:r.zone}) CREATE (s:Seller {id:r.id, orders:r.orders, category:r.cat, avg_kg:r.kg, loc:point({latitude:r.lat, longitude:r.lon})})-[:PICKS_UP_FROM]->(z)", seed.sellers, 200);
  batched("UNWIND $rows AS r MATCH (s:Seller {id:r.s}), (d:Dest {name:r.d}) CREATE (s)-[:SHIPS_ON {orders:r.n}]->(d)", seed.ships);
  progress("Computing pickup distances (point.distance) between all seller pairs…"); await tick();
  exec("MATCH (a:Seller), (b:Seller) WHERE a.id < b.id WITH a, b, point.distance(a.loc, b.loc) / 1000.0 AS km WHERE km <= $maxkm CREATE (a)-[:NEAR {km: km}]->(b)", { maxkm: MAX_NEAR_KM });

  // ---- 2. read what discovery needs, in canonical (id-sorted) order, exactly like model.load() ----
  progress("Loading seller and lane data…"); await tick();
  const couriers = {};
  for (const r of exec("MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) RETURN c.name AS n, c.base AS base, t.from_orders AS m, t.discount AS d ORDER BY n, m").rows)
    (couriers[r.n] ??= { base: r.base, tiers: [] }).tiers.push([r.m, r.d]);
  const dests = exec("MATCH (d:Dest) RETURN d.name AS d ORDER BY d").rows.map((r) => r.d);
  const di = new Map(dests.map((d, i) => [d, i]));
  const sellers = new Map();
  for (const r of exec("MATCH (s:Seller)-[:PICKS_UP_FROM]->(z:Zone)-[:IN_HUB]->(h:Hub) RETURN s.id AS id, s.orders AS orders, z.name AS zone, h.name AS hub, s.category AS cat ORDER BY id").rows)
    sellers.set(r.id, { ...r, vec: new Array(dests.length).fill(0) });
  for (const r of exec("MATCH (s:Seller)-[x:SHIPS_ON]->(d:Dest) RETURN s.id AS s, d.name AS d, x.orders AS n").rows) sellers.get(r.s).vec[di.get(r.d)] = r.n;
  const near = new Map([...sellers.keys()].map((id) => [id, new Map()]));
  for (const r of exec("MATCH (a:Seller)-[r:NEAR]->(b:Seller) RETURN a.id AS a, b.id AS b, r.km AS km").rows) { near.get(r.a).set(r.b, r.km); near.get(r.b).set(r.a, r.km); }
  const data = { couriers, dests, sellers, near };
  const retail = Math.min(...Object.values(couriers).map((c) => c.base));

  const cache = new Map();
  const clamp = (p) => [Math.min(80, Math.max(5, +p.radius ?? 40)), Math.min(100000, Math.max(0, +p.cost ?? 2000)), Math.min(1, Math.max(0.25, +p.scale ?? 1))];
  const stateFor = (p) => {
    const key = clamp(p).join("|");
    if (!cache.has(key)) { const t0 = performance.now(); const [st, groups, market] = buildState(data, ...clamp(p)); st.ms = Math.round(performance.now() - t0);
      if (cache.size >= 64) cache.delete(cache.keys().next().value); cache.set(key, { st, groups, market }); }
    return cache.get(key);
  };
  const stored = () => { const r = exec("MATCH (p:Pool) RETURN count(p) AS pools, sum(p.net_saving) AS net").rows[0]; return { pools: r.pools, net: r.net ?? 0 }; };

  // ---- 3. persist pools into the in-browser Relate store (port of pool.write_pools + validate) ----
  const commit = (params) => {
    const { st, groups, market } = stateFor(params), { cost, scale } = st.params;
    exec("MATCH (p:Pool) DETACH DELETE p");
    exec("MATCH (s:Seller) SET s.pooled = false, s.pool = null, s.saving_inr = 0.0");
    batched("UNWIND $rows AS r CREATE (:Pool {id:r.id, name:r.name, size:r.size, cost:toFloat(r.cost)})", st.pools.map((p) => ({ id: p.id, name: p.name, size: p.size, cost })));
    batched("UNWIND $rows AS r MATCH (s:Seller {id:r.s}), (p:Pool {id:r.p}) CREATE (s)-[:MEMBER_OF]->(p)", st.pools.flatMap((p) => p.members.map((s) => ({ s, p: p.id }))));
    exec("MATCH (p:Pool)<-[:MEMBER_OF]-(s:Seller)-[x:SHIPS_ON]->(d:Dest) WITH p, d, sum(x.orders) AS vol CREATE (p)-[:SHIPS_TO {volume: vol}]->(d)");
    exec("MATCH (p:Pool)-[st:SHIPS_TO]->(:Dest) " +
      "CALL (st) { MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) WHERE t.from_orders <= st.volume " +
      "WITH c, max(t.from_orders) AS m MATCH (c)-[:HAS_TIER]->(t2:Tier {from_orders: m}) " +
      "RETURN c.name AS courier, c.base * (1 - $scale * t2.discount) AS rate, $scale * t2.discount AS disc ORDER BY rate, courier LIMIT 1 } " +
      "SET st.courier = courier, st.rate = rate, st.discount = disc, st.saving = st.volume * ($retail - rate)", { retail: market.retail, scale });
    exec("MATCH (p:Pool)-[st:SHIPS_TO]->(:Dest) WITH p, sum(st.saving) AS g, sum(st.volume) AS v SET p.volume = v, p.gross_saving = g, p.net_saving = g - p.cost, p.tier_scale = $scale", { scale });
    exec("MATCH (s:Seller)-[:MEMBER_OF]->(p:Pool), (s)-[x:SHIPS_ON]->(d:Dest), (p)-[st:SHIPS_TO]->(d) WITH s, p, sum(x.orders * ($retail - st.rate)) AS g SET s.pooled = true, s.pool = p.id, s.saving_inr = g - toFloat(p.cost) / p.size", { retail: market.retail });
    // validate: Cypher pricing must equal the JS model's, volume conserved, totals agree
    const bad = exec("MATCH (p:Pool)-[st:SHIPS_TO]->(d:Dest) RETURN p.id AS p, d.name AS d, st.volume AS v, st.rate AS r").rows.filter((l) => Math.abs(l.r - market.rate(l.v)[0]) > 1e-9);
    if (bad.length) throw new Error(`graph pricing disagrees with the model on ${bad.length} lanes`);
    const gNet = exec("MATCH (p:Pool) RETURN sum(p.net_saving) AS n").rows[0].n ?? 0, jsNet = groups.reduce((a, g) => a + netValue(g, sellers, market, cost), 0);
    if (Math.abs(gNet - jsNet) > 1e-4) throw new Error(`net saving mismatch: graph ${gNet} vs model ${jsNet}`);
    return stored();
  };

  const runCypher = (q) => {
    q = q.trim().replace(/;+\s*$/, "").trim();
    if (!q) throw new Error("empty query");
    if (q.includes(";")) throw new Error("one statement at a time");
    if (WRITE_WORDS.test(q)) throw new Error("read-only console: write clauses are not allowed");
    if (/\bCALL\b/i.test(q) && !SAFE_CALL.test(q)) throw new Error("only CALL db.schema.*, db.labels, db.relationshipTypes, db.propertyKeys and CALL { } / CALL (x) { } are allowed");
    const r = exec(q);
    const rows = r.rows.slice(0, 100), cols = r.columns?.length ? r.columns : rows[0] ? Object.keys(rows[0]) : [];
    return { columns: cols, rows: rows.map((row) => cols.map((c) => row[c] ?? null)), truncated: r.rows.length > 100 };
  };

  // start in the same state as the committed store: pools for the default settings, persisted
  progress("Discovering pools and saving them to the store…"); await tick();
  commit(DEFAULTS);

  return {
    getInit: () => ({ dests, retail, stored: stored(),
      sellers: [...sellers.values()].map((s) => ({ id: s.id, orders: s.orders, zone: s.zone, hub: s.hub, cat: s.cat,
        lanes: Object.fromEntries(s.vec.flatMap((n, i) => (n ? [[dests[i], n]] : []))) })) }),
    getState: (p) => stateFor(p).st,
    runCypher, commit,
    _data: data, // exposed for the parity test
  };
}
