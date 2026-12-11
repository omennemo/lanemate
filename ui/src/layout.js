// Deterministic force layout: pools are big nodes, their sellers orbit them,
// solo sellers sit in a band along the bottom. Pure function, no React.
import { HUB_COLORS } from "./format.js";

function rng(seed) { // mulberry32: same data -> same picture
  return () => {
    seed |= 0; seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function computeLayout(pools, sellers, assign, W, H) {
  const rand = rng(7);
  const SOLO_BAND = 46;
  const nodes = [], links = [], poolNode = {};
  pools.forEach((p, i) => {
    const a = (i / Math.max(1, pools.length)) * Math.PI * 2 - Math.PI / 2;
    const n = { t: "p", id: p.id, p, color: HUB_COLORS[p.hub], r: 9 + Math.sqrt(p.volume) / 5.2, vx: 0, vy: 0,
      x: W / 2 + Math.cos(a) * W * 0.32, y: (H - SOLO_BAND) * 0.5 + Math.sin(a) * H * 0.28 };
    poolNode[p.id] = n; nodes.push(n);
  });
  let k = 0;
  sellers.forEach((s) => {
    const pid = assign[s.id]?.[0];
    const n = { t: "s", id: s.id, s, pooled: !!pid, color: HUB_COLORS[s.hub], r: 3.4, vx: 0, vy: 0 };
    if (pid) {
      const c = poolNode[pid];
      n.x = c.x + (rand() - 0.5) * 60; n.y = c.y + (rand() - 0.5) * 60;
      n.pool = c; links.push({ a: n, b: c });
    } else {
      n.x = 40 + ((k++ * 53) % Math.max(1, W - 80)); n.y = H - 24 + (rand() - 0.5) * 12;
    }
    nodes.push(n);
  });

  const floorY = H - SOLO_BAND - 18;
  const tick = (alpha) => {
    for (let i = 0; i < nodes.length; i++) for (let j = i + 1; j < nodes.length; j++) {
      const a = nodes[i], b = nodes[j];
      let dx = b.x - a.x, dy = b.y - a.y; const d2 = dx * dx + dy * dy + 0.01;
      if (d2 > 25600) continue;
      const d = Math.sqrt(d2), minD = a.r + b.r + 3;
      const f = ((a.t === "p" && b.t === "p") ? 2600 : 60) / d2 + (d < minD ? (minD - d) * 0.3 : 0);
      dx /= d; dy /= d;
      a.vx -= dx * f * alpha; a.vy -= dy * f * alpha; b.vx += dx * f * alpha; b.vy += dy * f * alpha;
    }
    for (const l of links) {
      const dx = l.b.x - l.a.x, dy = l.b.y - l.a.y, d = Math.sqrt(dx * dx + dy * dy) + 0.01;
      const rest = l.b.r + 10 + Math.sqrt(l.b.p.size) * 3.2, f = (d - rest) * 0.04;
      l.a.vx += (dx / d) * f; l.a.vy += (dy / d) * f; l.b.vx -= (dx / d) * f * 0.15; l.b.vy -= (dy / d) * f * 0.15;
    }
    for (const n of nodes) {
      if (n.t === "s" && !n.pooled) n.vy += (H - 24 - n.y) * 0.02;
      if (n.t === "p") { n.vx += (W / 2 - n.x) * 0.002; n.vy += ((H - SOLO_BAND) * 0.5 - n.y) * 0.002; }
      n.vx *= 0.82; n.vy *= 0.82;
      n.x = Math.max(14, Math.min(W - 14, n.x + n.vx));
      n.y = Math.max(14, Math.min(n.t === "s" && !n.pooled ? H - 12 : floorY, n.y + n.vy));
    }
  };
  for (let it = 0; it < 320; it++) tick(1 - it / 320);

  // scale the pooled cluster to fill the canvas (keeps the relative geometry)
  const act = nodes.filter((n) => n.t === "p" || n.pooled);
  if (act.length) {
    const xs = act.map((n) => n.x), ys = act.map((n) => n.y);
    const x0 = Math.min(...xs) - 20, x1 = Math.max(...xs) + 20, y0 = Math.min(...ys) - 20, y1 = Math.max(...ys) + 20;
    const top = 44, bottom = floorY - 6;
    const f = Math.max(0.6, Math.min((W - 80) / (x1 - x0), (bottom - top) / (y1 - y0), 1.7));
    const cx = (x0 + x1) / 2, cy = (y0 + y1) / 2, tx = W / 2, ty = (top + bottom) / 2;
    for (const n of act) { n.x = tx + (n.x - cx) * f; n.y = ty + (n.y - cy) * f; n.r *= n.t === "p" ? 1 + (f - 1) * 0.6 : 1 + (f - 1) * 0.6; }
  }
  return { nodes, links, soloCount: nodes.filter((n) => n.t === "s" && !n.pooled).length };
}
