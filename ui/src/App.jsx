import { useEffect, useMemo, useRef, useState } from "react";
import { BACKEND, getInit, getState, onProgress } from "./api.js";
import Controls, { DEFAULTS } from "./components/Controls.jsx";
import StrategyCards from "./components/StrategyCards.jsx";
import GraphView from "./components/GraphView.jsx";
import DetailPanel from "./components/DetailPanel.jsx";
import CypherConsole from "./components/CypherConsole.jsx";
import StoreBar from "./components/StoreBar.jsx";

export default function App() {
  const [init, setInit] = useState(null);
  const [params, setParams] = useState(DEFAULTS);
  const [data, setData] = useState(null);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState(null);
  const [selected, setSelected] = useState(null);
  const [tab, setTab] = useState("details");
  const [stored, setStored] = useState(null);
  const [progress, setProgress] = useState("");
  const seq = useRef(0);

  useEffect(() => {
    onProgress(setProgress);   // registered before getInit so no boot message is missed
    getInit().then((d) => { setInit(d); setStored(d.stored); }).catch((e) => setError(e.message));
  }, []);

  // Recompute pools whenever a control changes (debounced; stale responses are dropped).
  useEffect(() => {
    const id = ++seq.current;
    setBusy(true);
    const t = setTimeout(() => {
      getState(params)
        .then((d) => { if (id === seq.current) { setData(d); setError(null); setBusy(false); } })
        .catch((e) => { if (id === seq.current) { setError(e.message); setBusy(false); } });
    }, 250);
    return () => clearTimeout(t);
  }, [params]);

  // Pool ids are renumbered when parameters change, so a stale selection would point at a different pool.
  const changeParams = (update) => { setSelected(null); setParams(update); };

  const sellers = init?.sellers;
  const graph = useMemo(() => data && sellers && { pools: data.pools, assign: data.assign }, [data, sellers]);

  if (error && !data) return <div className="fatal"><h1>LaneMate</h1><p role="alert">{BACKEND === "wasm" ? "Could not start the in-browser Relate engine" : "Could not reach the API"}: {error}</p>
    {BACKEND === "api" && <p>Start it with <code>python3 src/app.py</code> and reload.</p>}</div>;
  if (!init || !data) return <div className="fatal"><h1>LaneMate</h1><p>{progress || "Loading the graph…"}</p>
    {BACKEND === "wasm" && <p className="hint">First load downloads the Relate engine (about 3 MB compressed), then builds the graph in your browser. This takes a few seconds.</p>}</div>;

  return (
    <div className="app">
      <header>
        <div>
          <h1>LaneMate</h1>
          <p>Small sellers can't reach courier volume discounts alone. LaneMate finds who can ship together, within one pickup run, and prices what their combined volume unlocks. Synthetic data; rate cards are illustrative.</p>
          {BACKEND === "wasm" && <p className="badge">Relate is running in your browser (WebAssembly). Nothing is sent to a server.</p>}
        </div>
        {stored && <StoreBar stored={stored} data={data} onStored={setStored} busy={busy} />}
      </header>
      <Controls params={params} onChange={changeParams} busy={busy} />
      {error && <div className="error" role="alert">{error}</div>}
      <div className={busy ? "dim" : ""}><StrategyCards strategies={data.strategies} /></div>
      <div className="main">
        <GraphView pools={graph.pools} sellers={sellers} assign={graph.assign} selected={selected} onSelect={(s) => { setSelected(s); setTab("details"); }} />
        <aside>
          <div className="tabs" role="tablist">
            <button role="tab" aria-selected={tab === "details"} className={tab === "details" ? "on" : ""} onClick={() => setTab("details")}>Details</button>
            <button role="tab" aria-selected={tab === "cypher"} className={tab === "cypher" ? "on" : ""} onClick={() => setTab("cypher")}>Cypher</button>
          </div>
          {tab === "details"
            ? <DetailPanel data={data} sellers={sellers} retail={init.retail} selected={selected} onSelect={setSelected} />
            : <CypherConsole />}
        </aside>
      </div>
      <footer>Pool discovery over {sellers.length} sellers took {data.ms} ms. Pools shown are computed live from the Relate graph's NEAR edges; "Save to Relate" persists them{BACKEND === "wasm" ? " in this browser tab's Relate store" : ""}.</footer>
    </div>
  );
}
