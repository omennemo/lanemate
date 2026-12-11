import { inr } from "../format.js";

export const DEFAULTS = { radius: 40, cost: 2000, scale: 1 };

function Slider({ label, hint, value, min, max, step, onChange, show }) {
  return (
    <label className="slider">
      <span className="slider-top"><span>{label}</span><b>{show(value)}</b></span>
      <input type="range" min={min} max={max} step={step} value={value} onChange={(e) => onChange(Number(e.target.value))} />
      <span className="hint">{hint}</span>
    </label>
  );
}

export default function Controls({ params, onChange, busy }) {
  const set = (k) => (v) => onChange((p) => ({ ...p, [k]: v }));
  return (
    <section className="controls" aria-label="Pooling assumptions">
      <Slider label="Max pickup distance" hint="every pair in a pool must be this close (one courier run)"
        value={params.radius} min={10} max={80} step={5} onChange={set("radius")} show={(v) => `${v} km`} />
      <Slider label="Pool running cost" hint="fixed ₹/month per pool; pools that can't cover it dissolve"
        value={params.cost} min={0} max={25000} step={500} onChange={set("cost")} show={inr} />
      <Slider label="Courier tier discounts" hint="share of the assumed volume discounts couriers really grant"
        value={params.scale} min={0.5} max={1} step={0.05} onChange={set("scale")} show={(v) => `${Math.round(v * 100)}%`} />
      <div className="controls-side">
        <button className="ghost" onClick={() => onChange(DEFAULTS)}>Reset</button>
        <span className={`dot ${busy ? "busy" : ""}`} aria-live="polite">{busy ? "recomputing…" : "up to date"}</span>
      </div>
    </section>
  );
}
