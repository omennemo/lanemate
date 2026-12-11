export default function StrategyCards({ strategies }) {
  return (
    <div className="cards">
      {strategies.map((s, i) => (
        <div key={s.name} className={`card ${i === 3 ? "hl" : ""}`}>
          <div className="t">{s.name}</div>
          <div className="v">₹{s.avg.toFixed(2)}<small> /shipment</small></div>
          <div className="s">{s.pct.toFixed(1)}% saved · {s.note}</div>
          <div className="bar"><i style={{ width: `${Math.min(100, s.pct * 2.5)}%` }} /></div>
        </div>
      ))}
    </div>
  );
}
