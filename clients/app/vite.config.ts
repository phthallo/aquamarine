import { defineConfig } from "vite";
import solid from "vite-plugin-solid";
import tailwindcss from "@tailwindcss/vite";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const repo = fileURLToPath(new URL("../..", import.meta.url));
const src = fileURLToPath(new URL("./src/", import.meta.url));
const { version } = JSON.parse(readFileSync(new URL("./package.json", import.meta.url), "utf8"));

// Tauri serves the built files from dist and runs the dev server on 1420.
// The stylesheet and the task views come from the Rails app so the two
// clients share them.
export default defineConfig({
  plugins: [solid(), tailwindcss()],
  clearScreen: false,
  // Extensions compare their minAppVersion against this.
  define: { __APP_VERSION__: JSON.stringify(version) },
  // Relative asset paths let one build serve Tauri and the Rails /app route.
  base: "./",
  resolve: { alias: [{ find: /^~\//, replacement: src }] },
  server: { port: 1420, strictPort: true, fs: { allow: [repo] } },
  // published.html is the public page Rails serves at /p/:slug; site.html
  // carries the script tags of the home and docs pages.
  build: {
    target: ["es2022", "safari16"],
    minify: false,
    rollupOptions: {
      input: {
        index: fileURLToPath(new URL("./index.html", import.meta.url)),
        published: fileURLToPath(new URL("./published.html", import.meta.url)),
        site: fileURLToPath(new URL("./site.html", import.meta.url))
      }
    }
  },
  test: { include: ["test/**/*.test.{js,ts,tsx}"], environment: "jsdom" }
});
