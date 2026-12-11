// Backend switch. Default: the Python API in src/app.py (local run). With VITE_BACKEND=wasm (GitHub Pages
// build) the same four calls run against a Relate database compiled to WebAssembly, inside a Web Worker.
export const BACKEND = __BACKEND__; // "api" | "wasm", fixed at build time (see vite.config.js)

async function parse(r) {
  let d = {};
  try { d = await r.json(); } catch { /* non-JSON error body */ }
  if (!r.ok) throw new Error(d.error || `${r.status} ${r.statusText}`);
  return d;
}
const post = (url, body) =>
  fetch(url, { method: "POST", headers: { "X-LaneMate": "1", "Content-Type": "application/json" }, body: JSON.stringify(body) }).then(parse);

const http = {
  getInit: () => fetch("/api/init").then(parse),
  getState: ({ radius, cost, scale }) => fetch(`/api/state?radius=${radius}&cost=${cost}&scale=${scale}`).then(parse),
  runCypher: (q) => post("/api/cypher", { q }),
  commitPools: (params) => post("/api/commit", params),
  onProgress: () => () => {},
};

// The dynamic import sits behind a build-time constant, so the API build never bundles the 9 MB engine.
const engine = () => (__BACKEND__ === "wasm" ? import("./engine/client.js") : Promise.resolve(http));
export const getInit = () => engine().then((e) => e.getInit());
export const getState = (p) => engine().then((e) => e.getState(p));
export const runCypher = (q) => engine().then((e) => e.runCypher(q));
export const commitPools = (p) => engine().then((e) => e.commitPools(p));
export const onProgress = (f) => { if (__BACKEND__ === "wasm") engine().then((e) => e.onProgress(f)); };
