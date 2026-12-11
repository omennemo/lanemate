// Parity gate for the in-browser backend: the JS port + the WASM Relate engine must reproduce the
// Python app's results. Run: `npm test`  (needs `python3 src/export_reference.py` output: test/reference.json)
import fs from "node:fs";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import init, { RelateDb } from "@relate/relate-wasm";
import { createEngine } from "../src/engine/engine.js";

const here = (p) => fileURLToPath(new URL(p, import.meta.url));
await init({ module_or_path: fs.readFileSync(fileURLToPath(import.meta.resolve("@relate/relate-wasm/relate_bg.wasm"))) });
const seed = JSON.parse(fs.readFileSync(here("../public/seed.json"), "utf8"));
const refs = JSON.parse(fs.readFileSync(here("./reference.json"), "utf8"));

let t = performance.now();
const engine = await createEngine(new RelateDb(), seed);
console.log(`engine boot (graph build + NEAR + default commit): ${Math.round(performance.now() - t)} ms`);

// ---- deep compare: strings/ints exact, floats to 1e-9 relative ----
const diffs = [];
function cmp(a, b, path) {
  if (diffs.length > 8) return;
  if (typeof a === "number" && typeof b === "number") {
    if (Number.isInteger(a) && Number.isInteger(b)) { if (a !== b) diffs.push(`${path}: ${a} != ${b}`); }
    else if (Math.abs(a - b) > 1e-9 * Math.max(1, Math.abs(a), Math.abs(b))) diffs.push(`${path}: ${a} != ${b}`);
  } else if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return void diffs.push(`${path}: length ${a.length} != ${b.length}`);
    a.forEach((x, i) => cmp(x, b[i], `${path}[${i}]`));
  } else if (a && b && typeof a === "object" && typeof b === "object") {
    const ka = Object.keys(a).sort(), kb = Object.keys(b).sort();
    if (ka.join() !== kb.join()) return void diffs.push(`${path}: keys ${ka} != ${kb}`);
    ka.forEach((k) => cmp(a[k], b[k], `${path}.${k}`));
  } else if (a !== b) diffs.push(`${path}: ${JSON.stringify(a)} != ${JSON.stringify(b)}`);
}

let failed = 0;
for (const ref of refs) {
  const { radius, cost, scale } = ref.params;
  diffs.length = 0;
  const got = JSON.parse(JSON.stringify(engine.getState({ radius, cost, scale })));
  delete got.ms;
  cmp(got, ref, "state");
  const ok = diffs.length === 0; if (!ok) failed++;
  console.log(`${ok ? "PASS" : "FAIL"}  radius=${radius} cost=${cost} scale=${scale}: ${got.pools.length} pools, graph pools ${got.strategies[3].pct.toFixed(2)}%`);
  diffs.slice(0, 5).forEach((d) => console.log("      " + d));
}

// ---- the in-browser Relate store vs the committed CLI store, via the same Cypher ----
const probes = [
  "MATCH (p:Pool) RETURN p.id AS id, p.size AS size, p.volume AS vol, round(p.net_saving) AS net ORDER BY id",
  "MATCH (p:Pool {id:'P01'})-[st:SHIPS_TO]->(d:Dest) RETURN d.name AS d, st.volume AS v, st.courier AS c, round(st.rate*100)/100 AS rate ORDER BY v DESC, d",
  "MATCH (s:Seller {id:'S001'}) RETURN s.pool AS pool, round(s.saving_inr) AS saved",
  "MATCH ()-[r:NEAR]->() RETURN count(r) AS n",
  "MATCH (s:Seller {pooled:false}) RETURN count(s) AS solo",
];
let cli = true;
try { execFileSync("relate", ["--version"]); } catch { cli = false; }
if (cli) {
  for (const q of probes) {
    const got = engine.runCypher(q).rows;
    const want = execFileSync("relate", ["query", q, "--database", here("../../data/pool.rl"), "--mode", "jsonl", "--max-rows", "0"], { encoding: "utf8" })
      .trim().split("\n").filter(Boolean).map((l) => Object.values(JSON.parse(l)));
    diffs.length = 0; cmp(got, want, "rows"); const ok = diffs.length === 0; if (!ok) failed++;
    console.log(`${ok ? "PASS" : "FAIL"}  wasm store == CLI store: ${q.slice(0, 70)}…`);
    diffs.slice(0, 3).forEach((d) => console.log("      " + d));
  }
} else console.log("SKIP  relate CLI not found; skipping WASM-vs-CLI store comparison");

// ---- console guard ----
let blocked = false; try { engine.runCypher("MATCH (n) DETACH DELETE n"); } catch { blocked = true; }
console.log(`${blocked ? "PASS" : "FAIL"}  console refuses write queries`); if (!blocked) failed++;

console.log(failed ? `\n${failed} FAILED` : "\nALL PARITY CHECKS PASSED");
process.exit(failed ? 1 : 0);
