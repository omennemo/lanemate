import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

// `npm run dev` proxies /api to the Python server (python3 src/app.py, port 8000).
// `VITE_BACKEND=wasm npm run build -- --base=/lanemate/` builds the GitHub Pages demo (Relate in the browser).
// Compile-time switch: with "api" the in-browser engine (9 MB WASM + worker) is never bundled.
const BACKEND = process.env.VITE_BACKEND === "wasm" ? "wasm" : "api";

export default defineConfig({
  define: { __BACKEND__: JSON.stringify(BACKEND) },
  publicDir: BACKEND === "wasm" ? "public" : false, // seed.json is only needed by the in-browser demo
  plugins: [react()],
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
  optimizeDeps: { exclude: ["@relate/relate-wasm"] },
  worker: { format: "es" },
  build: { outDir: "dist", sourcemap: false, target: "esnext" },
});
