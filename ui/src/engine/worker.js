// Web Worker: hosts the WASM Relate database and the LaneMate engine, so the ~2 s graph build and every
// pool search stay off the UI thread. Protocol: {id, op, args} -> {id, result} | {id, error}; {progress}.
import init, { RelateDb } from "@relate/relate-wasm";
import wasmUrl from "@relate/relate-wasm/relate_bg.wasm?url";
import { createEngine } from "./engine.js";

let engine = null;
const OPS = { getInit: (e) => e.getInit(), getState: (e, p) => e.getState(p), runCypher: (e, q) => e.runCypher(q), commit: (e, p) => e.commit(p) };

self.onmessage = async ({ data: { id, op, args } }) => {
  try {
    if (op === "boot") {
      self.postMessage({ progress: "Loading the Relate engine (WebAssembly)…" });
      await init({ module_or_path: wasmUrl });
      const seed = await (await fetch(args.seedUrl)).json();
      engine = await createEngine(new RelateDb(), seed, (progress) => self.postMessage({ progress }));
      self.postMessage({ id, result: true });
    } else {
      self.postMessage({ id, result: OPS[op](engine, ...args) });
    }
  } catch (e) {
    self.postMessage({ id, error: String(e?.message || e) });
  }
};
