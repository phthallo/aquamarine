import { defineConfig } from "vite";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../..", import.meta.url));

// Tauri serves the built files from dist and runs the dev server on 1420.
// The stylesheet and the task views come from the Rails app so the two
// clients share them.
export default defineConfig({
  clearScreen: false,
  resolve: { alias: [{ find: /^views\//, replacement: `${repo}app/javascript/views/` }] },
  server: { port: 1420, strictPort: true, fs: { allow: [repo] } },
  build: { target: ["es2022", "safari16"], minify: false },
  test: { include: ["test/**/*.test.js"] }
});
