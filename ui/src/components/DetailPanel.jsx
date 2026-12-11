import { inr, pct } from "../format.js";

function Summary({ data, nSellers, onSelect }) {
  const pools = [...data.pools].sort((a, b) => b.net - a.net);
  return (
    <>
      <h2>{pools.length} pools found</h2>
      <div className="sub">{nSellers - data.solo} of {nSellers} sellers pooled</div>
      <table>
        <thead><tr><th>pool</th><th>sellers</th><th>orders</th><th>net / mo</th></tr></thead>
        <tbody>
          {pools.map((p) => (
            <tr key={p.id} className="click" onClick={() => onSelect({ type: "pool", id: p.id })}>
              <td>{p.id} {p.name}</td><td>{p.size}</td><td>{p.volume}</td><td className="good">{inr(p.net)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">Click a pool to see its lanes and the tier each reached.</p>
    </>
  );
}

function PoolView({ pool, radius, onSelect }) {
  return (
    <>
      <h2>Pool {pool.id} · {pool.name}</h2>
      <div className="sub">{pool.size} sellers · {pool.volume.toLocaleString("en-IN")} orders/month · every pair within {radius} km</div>
      <div><b className="good">{inr(pool.net)}</b> saved per month, after {inr(pool.cost)} pool cost ({inr(pool.gross)} gross)</div>
      <table className="gap">
        <thead><tr><th>to</th><th>orders</th><th>courier</th><th>off</th><th>₹/ship</th><th>next tier</th></tr></thead>
        <tbody>
          {pool.lanes.map((l) => (
            <tr key={l.dest}>
              <td>{l.dest}</td><td>{l.vol}</td><td>{l.courier}</td>
              <td className={l.disc > 0 ? "good" : ""}>{l.disc > 0 ? "−" + pct(l.disc) : "–"}</td>
              <td>₹{l.rate.toFixed(1)}</td>
              <td className="need">{l.need ? `+${l.need} → −${pct(l.next_disc)}` : "top tier"}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="note">Each destination is priced on the pool's combined volume to it. "next tier" = extra monthly orders on that lane that unlock the next discount.</p>
      <h3>What if…? Solo sellers who could join</h3>
      {pool.recruit.length ? (
        <table>
          <thead><tr><th>seller</th><th>orders</th><th>pool gains</th></tr></thead>
          <tbody>
            {pool.recruit.map((r) => (
              <tr key={r.seller} className="click" onClick={() => onSelect({ type: "seller", id: r.seller })}>
                <td>{r.seller}</td><td>{r.orders}</td><td className="good">+{inr(r.gain)}/mo</td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : <p className="note">No solo seller within {radius} km of every member would add value.</p>}
    </>
  );
}

function SellerView({ seller, pool, save, retail, onSelect }) {
  const lanes = Object.entries(seller.lanes).sort((a, b) => b[1] - a[1]);
  return (
    <>
      <h2>Seller {seller.id}</h2>
      <div className="sub">{seller.cat} · picks up in {seller.zone} · {seller.orders} orders/month</div>
      {pool ? (
        <div>In pool <button className="link" onClick={() => onSelect({ type: "pool", id: pool.id })}>{pool.id} · {pool.name}</button>.
          Saves <b className="good">{inr(save)}</b>/month (net of its {inr(pool.cost / pool.size)} share of pool cost).</div>
      ) : (
        <div>Ships alone at retail <b>₹{retail.toFixed(1)}</b>/shipment: no pool within reach has enough combined volume to cover its cost.</div>
      )}
      <table className="gap">
        <thead><tr><th>to</th><th>orders</th><th>alone</th><th>pooled</th></tr></thead>
        <tbody>
          {lanes.map(([d, n]) => {
            const pl = pool?.lanes.find((l) => l.dest === d);
            return <tr key={d}><td>{d}</td><td>{n}</td><td>₹{retail.toFixed(1)}</td>
              <td className={pl ? "good" : ""}>{pl ? "₹" + pl.rate.toFixed(1) : "–"}</td></tr>;
          })}
        </tbody>
      </table>
    </>
  );
}

export default function DetailPanel({ data, sellers, retail, selected, onSelect }) {
  const pool = selected?.type === "pool" ? data.pools.find((p) => p.id === selected.id) : null;
  const seller = selected?.type === "seller" ? sellers.find((s) => s.id === selected.id) : null;
  if (pool) return <PoolView pool={pool} radius={data.params.radius} onSelect={onSelect} />;
  if (seller) {
    const [pid, save] = data.assign[seller.id] || [];
    return <SellerView seller={seller} pool={data.pools.find((p) => p.id === pid)} save={save} retail={retail} onSelect={onSelect} />;
  }
  return <Summary data={data} nSellers={sellers.length} onSelect={onSelect} />;
}
