// Pure-JS port of src/model.py (pricing + pool discovery) and src/app.py:build_state.
// No I/O and no DOM, so it runs in the browser worker and in Node. It mirrors the Python's
// arithmetic order and tie-breaking on purpose; `npm test` (ui/test/parity.mjs) checks it
// reproduces Python's results exactly. Change one side and the other must follow.

// Python's round() is half-to-even; Math.round is half-up. Matters only on exact .5.
export function pyRound(x) {
  const f = Math.floor(x), d = x - f;
  if (d < 0.5) return f;
  if (d > 0.5) return f + 1;
  return f % 2 === 0 ? f : f + 1;
}
const fmt0 = (x) => String(pyRound(x));

// CPython >= 3.12 sums floats with Neumaier compensation; match it so last-bit rounding agrees.
export function pySum(xs) {
  let f = 0, c = 0.0;
  for (const x of xs) {
    const t = f + x;
    if (Number.isFinite(t)) c += Math.abs(f) >= Math.abs(x) ? (f - t) + x : (x - t) + f;
    f = t;
  }
  return Number.isFinite(c) && Number.isFinite(f) ? f + c : f;
}

const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const cmpTuple = (x, y) => { for (let i = 0; i < x.length; i++) { const c = cmp(x[i], y[i]); if (c) return c; } return 0; };

export class Market {
  /** couriers: {name: {base, tiers: [[minOrders, discount], ...]}} */
  constructor(couriers, scale = 1.0) {
    this.c = {};
    for (const [n, v] of Object.entries(couriers)) this.c[n] = { base: v.base, tiers: v.tiers.map(([m, d]) => [m, d * scale]) };
    this.retail = Math.min(...Object.values(this.c).map((v) => v.base));
    this._rate = new Map(); this._smooth = new Map();
  }
  static disc(tiers, vol) { let d = 0.0; for (const [m, x] of tiers) if (vol >= m) d = x; return d; }

  /** [rate, courier, discount]: cheapest courier at this lane volume (step tiers). */
  rate(vol) {
    let r = this._rate.get(vol);
    if (!r) {
      for (const [n, v] of Object.entries(this.c)) {
        const d = Market.disc(v.tiers, vol), cand = [v.base * (1 - d), n, d];
        if (!r || cmpTuple(cand, r) < 0) r = cand;
      }
      this._rate.set(vol, r);
    }
    return r;
  }
  /** Piecewise-linear discount curve; guides the greedy search only. */
  smooth(vol) {
    let r = this._smooth.get(vol);
    if (r === undefined) {
      let best = this.retail;
      for (const v of Object.values(this.c)) {
        const pts = [[0, 0.0], ...v.tiers.filter(([m]) => m > 0)];
        let d = pts[pts.length - 1][1];
        for (let i = 0; i + 1 < pts.length; i++) {
          const [m0, d0] = pts[i], [m1, d1] = pts[i + 1];
          if (vol <= m1) { d = d0 + ((d1 - d0) * (vol - m0)) / (m1 - m0); break; }
        }
        best = Math.min(best, v.base * (1 - d));
      }
      r = best; this._smooth.set(vol, r);
    }
    return r;
  }
  /** [ordersNeeded, discount, courier] for the nearest higher tier, or null. */
  nextTier(vol) {
    const curDisc = this.rate(vol)[2]; let best = null;
    for (const [n, v] of Object.entries(this.c)) {
      const own = Market.disc(v.tiers, vol);
      for (const [m, d] of v.tiers) {
        if (m > vol && d > own && d > curDisc) { const cand = [m - vol, d, n]; if (!best || cmpTuple(cand, best) < 0) best = cand; }
      }
    }
    return best;
  }
  gross(vec, step = true) {
    const terms = [];
    for (const v of vec) if (v > 0) terms.push(v * (this.retail - (step ? this.rate(v)[0] : this.smooth(v))));
    return pySum(terms);
  }
}

export function vsum(members, sellers) {
  const out = new Array(sellers.get(members[0]).vec.length).fill(0);
  for (const m of members) { const v = sellers.get(m).vec; for (let i = 0; i < v.length; i++) out[i] += v[i]; }
  return out;
}
export function netValue(members, sellers, market, cost) {
  return members.length < 2 ? 0.0 : market.gross(vsum(members, sellers)) - cost;
}

class Heap { // min-heap on [negGain, a, b]
  constructor() { this.h = []; }
  static less(x, y) { return x[0] < y[0] || (x[0] === y[0] && (x[1] < y[1] || (x[1] === y[1] && x[2] < y[2]))); }
  push(e) { const h = this.h; h.push(e); let i = h.length - 1;
    while (i > 0) { const p = (i - 1) >> 1; if (!Heap.less(h[i], h[p])) break; [h[i], h[p]] = [h[p], h[i]]; i = p; } }
  pop() { const h = this.h, top = h[0], last = h.pop();
    if (h.length) { h[0] = last; let i = 0;
      for (;;) { const l = 2 * i + 1, r = l + 1; let m = i;
        if (l < h.length && Heap.less(h[l], h[m])) m = l; if (r < h.length && Heap.less(h[r], h[m])) m = r;
        if (m === i) break; [h[i], h[m]] = [h[m], h[i]]; i = m; } }
    return top; }
  get length() { return this.h.length; }
}

/**
 * sellers: Map id -> {vec, ...} in canonical (id-sorted) order. near: Map id -> Map id -> km.
 * Complete-linkage merging over NEAR edges; returns an array of member-id arrays.
 */
export function discoverPools(sellers, near, market, radius, cost) {
  const pools = new Map(), sid2p = new Map(); let nxt = 0;
  for (const [sid, s] of sellers) { pools.set(nxt, { m: [sid], vec: s.vec.slice() }); sid2p.set(sid, nxt); nxt++; }
  const compat = new Map([...pools.keys()].map((k) => [k, new Set()]));
  for (const [a, nb] of near) for (const [b, km] of nb) if (km <= radius) compat.get(sid2p.get(a)).add(sid2p.get(b));
  const add = (x, y) => x.map((v, i) => v + y[i]);
  const gain = (a, b) => { const va = add(pools.get(a).vec, pools.get(b).vec);
    return market.gross(va, false) - market.gross(pools.get(a).vec, false) - market.gross(pools.get(b).vec, false); };
  const heap = new Heap();
  for (const a of pools.keys()) for (const b of compat.get(a)) if (a < b) heap.push([-gain(a, b), a, b]);
  while (heap.length) {
    const [g, a, b] = heap.pop();
    if (-g <= 1e-9) break;
    if (!pools.has(a) || !pools.has(b)) continue;
    const c = nxt++;
    pools.set(c, { m: [...pools.get(a).m, ...pools.get(b).m], vec: add(pools.get(a).vec, pools.get(b).vec) });
    const ca = compat.get(a), cb = compat.get(b), cc = new Set();
    for (const x of ca) if (cb.has(x) && x !== a && x !== b) cc.add(x);
    compat.set(c, cc);
    for (const d of cc) { compat.get(d).add(c); heap.push([-gain(c, d), Math.min(c, d), Math.max(c, d)]); }
    for (const k of [a, b]) { for (const d of compat.get(k)) compat.get(d)?.delete(k); pools.delete(k); compat.delete(k); }
  }
  return [...pools.values()].filter((p) => p.m.length >= 2 && netValue(p.m, sellers, market, cost) > 0).map((p) => p.m);
}

export function evaluate(groups, sellers, market, cost) {
  let orders = 0; for (const s of sellers.values()) orders += s.orders;
  const parts = [], solo = []; let npools = 0; const inPool = new Set();
  for (const g of groups) { const nv = netValue(g, sellers, market, cost); parts.push(Math.max(0.0, nv)); if (nv > 0) { npools++; g.forEach((m) => inPool.add(m)); } }
  for (const [id, s] of sellers) if (!inPool.has(id)) solo.push(market.gross(s.vec));
  const saved = pySum(parts) + pySum(solo);
  return { saved, orders, avg: market.retail - saved / orders, pct: (100 * saved) / (orders * market.retail), pools: npools };
}

export function groupBy(sellers, key) {
  const d = new Map();
  for (const [id, s] of sellers) { if (!d.has(s[key])) d.set(s[key], []); d.get(s[key]).push(id); }
  return [...d.values()];
}

function mostCommon(items) { // Counter.most_common(1): first item reaching the max count
  const c = new Map(); for (const x of items) c.set(x, (c.get(x) || 0) + 1);
  let best = null, bc = 0; for (const [k, v] of c) if (v > bc) { best = k; bc = v; }
  return best;
}

/** Port of app.py:build_state. data = {couriers, dests, sellers (Map), near (Map)}. Returns [state, groups]. */
export function buildState(data, radius, cost, scale) {
  const { couriers, dests, sellers, near } = data;
  const market = new Market(couriers, scale);
  const groups = discoverPools(sellers, near, market, radius, cost)
    .sort((x, y) => (y.length - x.length) || cmp([...x].sort()[0], [...y].sort()[0]));
  const pools = [], assign = {}, pooled = new Set();
  groups.forEach((g, i) => {
    const pid = "P" + String(i + 1).padStart(2, "0"), vec = vsum(g, sellers), lanes = [], rates = {};
    dests.forEach((dest, di) => {
      const v = vec[di]; if (!v) return;
      const [rate, courier, disc] = market.rate(v), nt = market.nextTier(v);
      rates[di] = rate;
      lanes.push({ dest, vol: v, courier, rate, disc, need: nt ? nt[0] : null, next_disc: nt ? nt[1] : null });
    });
    lanes.sort((p, q) => q.vol - p.vol);
    const gross = pySum(lanes.map((l) => l.vol * (market.retail - l.rate)));
    const zones = g.map((s) => sellers.get(s).zone), zone = mostCommon(zones), nz = new Set(zones).size;
    const hub = mostCommon(g.map((s) => sellers.get(s).hub));
    pools.push({ id: pid, name: zone + (nz > 1 ? ` +${nz - 1} zones` : ""), hub, size: g.length,
      volume: vec.reduce((a, b) => a + b, 0), gross, net: gross - cost, cost, lanes, members: [...g].sort() });
    for (const s of g) {
      const sv = pySum(sellers.get(s).vec.flatMap((n, di) => (n ? [n * (market.retail - rates[di])] : [])));
      assign[s] = [pid, sv - cost / g.length]; pooled.add(s);
    }
  });
  pools.forEach((p, i) => {
    const g = groups[i], base = netValue(g, sellers, market, cost), cand = [];
    for (const [s, sd] of sellers) {
      if (pooled.has(s) || !g.every((m) => (near.get(s)?.get(m) ?? 1e9) <= radius)) continue;
      const gn = netValue([...g, s], sellers, market, cost) - base;
      if (gn > 0) cand.push([pyRound(gn), s, sd.orders]);
    }
    cand.sort((x, y) => cmpTuple(y, x));
    p.recruit = cand.slice(0, 3).map(([gain, seller, orders]) => ({ seller, orders, gain }));
  });
  const farShare = (gs) => { let pairs = 0, far = 0;
    for (const g of gs) for (let i = 0; i < g.length; i++) for (let j = i + 1; j < g.length; j++) { pairs++; if ((near.get(g[i])?.get(g[j]) ?? 1e9) > radius) far++; }
    return pairs ? (100 * far) / pairs : 0.0; };
  const hubs = groupBy(sellers, "hub");
  const strategies = [
    { name: "Solo (today)", note: "each seller on its own lane volume", ...evaluate([], sellers, market, cost) },
    { name: "Pool by exact pickup zone", note: "feasible, but too small to reach tiers", ...evaluate(groupBy(sellers, "zone"), sellers, market, cost) },
    { name: "Fixed city hubs (infeasible)",
      note: `ignores distance: ${fmt0(farShare(hubs))}% of member pairs are >${fmt0(radius)} km apart; an upper bound, not a plan`,
      ...evaluate(hubs, sellers, market, cost) },
    { name: "Graph-discovered pools", note: `every member pair within ${fmt0(radius)} km, found over the NEAR graph`, ...evaluate(groups, sellers, market, cost) },
  ];
  return [{ params: { radius, cost, scale }, strategies, pools, assign, solo: sellers.size - pooled.size }, groups, market];
}
