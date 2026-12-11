// Main-thread proxy to the worker. Same four calls as the HTTP API (see ../api.js).
let worker = null, booting = null, nextId = 1;
const pending = new Map(), listeners = new Set();

function ensure() {
  if (booting) return booting;
  worker = new Worker(new URL("./worker.js", import.meta.url), { type: "module" });
  worker.onmessage = ({ data }) => {
    if (data.progress) return listeners.forEach((f) => f(data.progress));
    const p = pending.get(data.id); if (!p) return;
    pending.delete(data.id); data.error ? p.reject(new Error(data.error)) : p.resolve(data.result);
  };
  worker.onerror = (e) => { const err = new Error(e.message || "worker failed"); pending.forEach((p) => p.reject(err)); pending.clear(); };
  booting = call("boot", { seedUrl: new URL(`${import.meta.env.BASE_URL}seed.json`, self.location.origin).href });
  return booting;
}
function call(op, ...args) {
  return new Promise((resolve, reject) => { const id = nextId++; pending.set(id, { resolve, reject }); worker.postMessage({ id, op, args: op === "boot" ? args[0] : args }); });
}
const run = (op, ...args) => ensure().then(() => call(op, ...args));

export const onProgress = (f) => { listeners.add(f); return () => listeners.delete(f); };
export const getInit = () => run("getInit");
export const getState = (params) => run("getState", params);
export const runCypher = (q) => run("runCypher", q);
export const commitPools = (params) => run("commit", params);
