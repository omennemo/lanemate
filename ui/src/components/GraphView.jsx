import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { computeLayout } from "../layout.js";
import { HUB_COLORS, pct } from "../format.js";

const HEIGHT = 600;

export default function GraphView({ pools, sellers, assign, selected, onSelect }) {
  const wrap = useRef(null), canvas = useRef(null);
  const [width, setWidth] = useState(900);

  useLayoutEffect(() => {
    const ro = new ResizeObserver(([e]) => setWidth(Math.max(320, Math.round(e.contentRect.width / 20) * 20)));
    ro.observe(wrap.current);
    return () => ro.disconnect();
  }, []);

  const layout = useMemo(() => computeLayout(pools, sellers, assign, width, HEIGHT), [pools, sellers, assign, width]);

  useEffect(() => {
    const cv = canvas.current, ctx = cv.getContext("2d"), dpr = window.devicePixelRatio || 1;
    cv.width = width * dpr; cv.height = HEIGHT * dpr; ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, HEIGHT);
    const isSel = (n) => selected && selected.type === (n.t === "p" ? "pool" : "seller") && selected.id === n.id;
    ctx.strokeStyle = "rgba(0,0,0,.09)"; ctx.lineWidth = 1;
    for (const l of layout.links) { ctx.beginPath(); ctx.moveTo(l.a.x, l.a.y); ctx.lineTo(l.b.x, l.b.y); ctx.stroke(); }
    if (layout.soloCount) {
      ctx.fillStyle = "#6b6a63"; ctx.font = "12px system-ui"; ctx.textAlign = "start";
      ctx.fillText(`shipping alone (${layout.soloCount} sellers): nearby volume too thin for a tier`, 14, HEIGHT - 44);
    }
    for (const n of layout.nodes) {
      if (n.t !== "s") continue;
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 7);
      if (n.pooled) { ctx.fillStyle = n.color; ctx.fill(); }
      else { ctx.fillStyle = "#fff"; ctx.fill(); ctx.strokeStyle = n.color; ctx.lineWidth = 1.4; ctx.stroke(); }
      if (isSel(n)) { ctx.strokeStyle = "#000"; ctx.lineWidth = 2; ctx.stroke(); }
    }
    for (const n of layout.nodes) {
      if (n.t !== "p") continue;
      const top = Math.max(0, ...n.p.lanes.map((l) => l.disc));
      ctx.beginPath(); ctx.arc(n.x, n.y, n.r, 0, 7); ctx.fillStyle = "#fff"; ctx.fill();
      ctx.strokeStyle = n.color; ctx.lineWidth = 2 + top * 8; ctx.stroke();
      if (isSel(n)) { ctx.beginPath(); ctx.arc(n.x, n.y, n.r + 5, 0, 7); ctx.strokeStyle = "#000"; ctx.lineWidth = 1.5; ctx.stroke(); }
      ctx.textAlign = "center"; ctx.fillStyle = "#1d1d1b"; ctx.font = "600 12px system-ui";
      ctx.fillText(top > 0 ? "−" + pct(top) : "0%", n.x, n.y + 4);
      ctx.font = "11px system-ui"; ctx.lineJoin = "round"; ctx.strokeStyle = "rgba(255,255,255,.92)"; ctx.lineWidth = 4;
      ctx.strokeText(n.p.name, n.x, n.y + 18); ctx.fillStyle = "#2b2a27"; ctx.fillText(n.p.name, n.x, n.y + 18);
    }
  }, [layout, selected, width]);

  const onClick = (e) => {
    const r = canvas.current.getBoundingClientRect(), x = e.clientX - r.left, y = e.clientY - r.top;
    let best = null, bd = Infinity;
    for (const n of layout.nodes) { const d = Math.hypot(n.x - x, n.y - y) - n.r; if (d < bd) { bd = d; best = n; } }
    if (best && bd < 6) onSelect({ type: best.t === "p" ? "pool" : "seller", id: best.id });
    else onSelect(null);
  };

  return (
    <div className="stage" ref={wrap}>
      <canvas ref={canvas} style={{ width: "100%", height: HEIGHT }} onClick={onClick}
        role="img" aria-label={`Graph of ${pools.length} pools and ${sellers.length} sellers`} />
      <div className="legend">
        {Object.entries(HUB_COLORS).map(([h, c]) => <span key={h} style={{ "--c": c }}>{h}</span>)}
        <span style={{ "--c": "#fff" }}>ring = pool (thicker = bigger discount) · hollow dot = solo seller</span>
      </div>
      <div className="hint-corner">click a pool or a seller</div>
    </div>
  );
}
