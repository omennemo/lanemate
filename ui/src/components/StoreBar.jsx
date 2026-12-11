import { useState } from "react";
import { BACKEND, commitPools } from "../api.js";
import { inr } from "../format.js";

// Shows what is persisted in the Relate store vs the pools currently on screen.
export default function StoreBar({ stored, data, onStored, busy }) {
  const [saving, setSaving] = useState(false), [err, setErr] = useState(null);
  const inSync = data && stored.pools === data.pools.length &&
    Math.abs(stored.net - data.pools.reduce((a, p) => a + p.net, 0)) < 1;

  const save = async () => {
    if (!window.confirm(BACKEND === "wasm" ? "Replace the Pool nodes in this tab's in-browser Relate store with the pools currently shown?" : "Overwrite the Pool nodes in data/pool.rl with the pools currently shown?")) return;
    setSaving(true); setErr(null);
    try { onStored(await commitPools(data.params)); } catch (e) { setErr(e.message); }
    setSaving(false);
  };

  return (
    <div className="storebar">
      <span className="store-label">{BACKEND === "wasm" ? "In-browser Relate store" : <>Relate store <code>data/pool.rl</code></>}</span>
      <span>{stored.pools} pools · {inr(stored.net)}/mo saved</span>
      <span className={`chip-state ${inSync ? "ok" : "diff"}`}>{inSync ? "matches this view" : "differs from this view"}</span>
      <button className="primary" disabled={saving || busy || inSync || !data} onClick={save}>{saving ? "Saving…" : "Save to Relate"}</button>
      {err && <span className="error inline" role="alert">{err}</span>}
    </div>
  );
}
