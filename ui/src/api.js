// Thin client for the Python API in src/app.py. POSTs carry X-LaneMate (see app.py).
async function parse(r) {
  let d = {};
  try { d = await r.json(); } catch { /* non-JSON error body */ }
  if (!r.ok) throw new Error(d.error || `${r.status} ${r.statusText}`);
  return d;
}

export const getInit = () => fetch("/api/init").then(parse);

export const getState = ({ radius, cost, scale }) =>
  fetch(`/api/state?radius=${radius}&cost=${cost}&scale=${scale}`).then(parse);

const post = (url, body) =>
  fetch(url, { method: "POST", headers: { "X-LaneMate": "1", "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(parse);

export const runCypher = (q) => post("/api/cypher", { q });
export const commitPools = (params) => post("/api/commit", params);
