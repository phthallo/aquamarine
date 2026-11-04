import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import { fileURLToPath } from "node:url";

const repo = fileURLToPath(new URL("../..", import.meta.url));

// Tauri serves the built files from dist and runs the dev server on 1420.
// The stylesheet and the task views come from the Rails app so the two
// clients share them.
export default defineConfig({
  plugins: [solid()],
  clearScreen: false,
  // Relative asset paths let one build serve Tauri and the Rails /app route.
  base: "./",
  resolve: { alias: [{ find: /^views\//, replacement: `${repo}app/javascript/views/` }] },
  server: { port: 1420, strictPort: true, fs: { allow: [repo] } },
  build: { target: ["es2022", "safari16"], minify: false },
  test: { include: ["test/**/*.test.{js,ts,tsx}"], environment: "jsdom" }
});
