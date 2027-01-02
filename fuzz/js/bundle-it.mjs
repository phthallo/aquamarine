import { createRequire } from "node:module"; import { readFileSync } from "node:fs"; import { resolve, dirname } from "node:path"; import { realpathSync } from "node:fs";
const app = "@REPO@/clients/app/";
const vite = realpathSync(app + "node_modules/vite/package.json");
const esbuild = createRequire(vite)("esbuild");
const here = dirname(new URL(import.meta.url).pathname);
await esbuild.build({ entryPoints: [here + "/entry.ts"], bundle: true, format: "esm", platform: "browser", outfile: here + "/bundle.mjs", nodePaths: [app + "node_modules"], logLevel: "silent", ignoreAnnotations: false, define: { "import.meta.env": "{}" }, jsx: "transform", jsxFactory: "String",
  loader: { ".css": "empty", ".woff2": "empty", ".svg": "text", ".wasm": "empty", ".png": "empty" },
  plugins: [{ name: "q", setup(b) { b.onResolve({ filter: /\?(raw|url|worker|inline)/ }, (a) => ({ path: resolve(a.resolveDir, a.path), namespace: "q" })); b.onLoad({ filter: /.*/, namespace: "q" }, () => ({ contents: "export default ''" })); } }] });
