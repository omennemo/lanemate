import { useState } from "react";
import { BACKEND, runCypher } from "../api.js";

const EXAMPLES = [
  ["Pools in the store", "MATCH (p:Pool) RETURN p.id AS pool, p.name AS name, p.size AS sellers, p.volume AS orders, round(p.net_saving) AS net_saving_inr ORDER BY orders DESC"],
  ["Lanes of pool P01", "MATCH (p:Pool {id:'P01'})-[st:SHIPS_TO]->(d:Dest) RETURN d.name AS destination, st.volume AS orders, st.courier AS courier, st.discount AS discount, round(st.rate*100)/100 AS rate ORDER BY orders DESC"],
  ["Who stays solo, by zone", "MATCH (s:Seller {pooled:false})-[:PICKS_UP_FROM]->(z:Zone) RETURN z.name AS zone, count(s) AS solo_sellers ORDER BY solo_sellers DESC"],
  ["Sellers near S001", "MATCH (:Seller {id:'S001'})-[r:NEAR]-(o:Seller) WHERE r.km <= 15 RETURN o.id AS seller, round(r.km*10)/10 AS km, o.pool AS pool ORDER BY km LIMIT 10"],
  ["Courier tiers", "MATCH (c:Courier)-[:HAS_TIER]->(t:Tier) RETURN c.name AS courier, c.base AS base, t.from_orders AS from_orders, t.discount AS discount ORDER BY courier, from_orders"],
  ["Graph schema", "CALL db.schema.visualization()"],
];

export default function CypherConsole() {
  const [q, setQ] = useState(EXAMPLES[0][1]);
  const [res, setRes] = useState(null), [err, setErr] = useState(null), [busy, setBusy] = useState(false);

  const run = async () => {
    setBusy(true); setErr(null);
    try { setRes(await runCypher(q)); } catch (e) { setErr(e.message); setRes(null); }
    setBusy(false);
  };

  return (
    <>
      <h2>Cypher console</h2>
      <div className="sub">Read-only queries against the saved Relate store {BACKEND === "wasm" ? "running in this tab (seeded from the repo's data/pool.rl)" : <>(<code>data/pool.rl</code>)</>}. Use <b>Save to Relate</b> to store the pools you are looking at.</div>
      <div className="chips">{EXAMPLES.map(([l, s]) => <button key={l} className="chip" onClick={() => setQ(s)}>{l}</button>)}</div>
      <textarea value={q} spellCheck={false} onChange={(e) => setQ(e.target.value)}
        onKeyDown={(e) => { if ((e.ctrlKey || e.metaKey) && e.key === "Enter") run(); }} aria-label="Cypher query" />
      <div className="row"><button className="primary" onClick={run} disabled={busy}>{busy ? "Running…" : "Run"}</button><span className="hint">Ctrl+Enter</span></div>
      {err && <div className="error" role="alert">{err}</div>}
      {res && (res.rows.length ? (
        <div className="results">
          <table>
            <thead><tr>{res.columns.map((c) => <th key={c}>{c}</th>)}</tr></thead>
            <tbody>{res.rows.map((r, i) => <tr key={i}>{r.map((v, j) => <td key={j}>{typeof v === "object" ? JSON.stringify(v).slice(0, 120) : String(v)}</td>)}</tr>)}</tbody>
          </table>
          {res.truncated && <p className="note">Showing the first 100 rows.</p>}
        </div>
      ) : <p className="note">No rows.</p>)}
    </>
  );
}
