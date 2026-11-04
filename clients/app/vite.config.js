import { defineConfig } from "vite";

// Tauri serves the built files from dist and runs the dev server on 1420.
export default defineConfig({
  clearScreen: false,
  server: { port: 1420, strictPort: true },
  build: { target: ["es2022", "safari16"], minify: false },
  test: { include: ["test/**/*.test.js"] }
});
