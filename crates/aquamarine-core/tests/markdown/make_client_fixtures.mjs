// Runs the desktop client's renderer and link extraction
// (clients/app/src/markdown.ts) over corpus.json and columns_corpus.json and
// writes client.json and columns_client.json.
// Uses the main checkout's node_modules; run from the repository root:
//   node crates/aquamarine-core/tests/markdown/make_client_fixtures.mjs <node_modules>
import { readFileSync, writeFileSync, mkdtempSync } from "node:fs";
import { createRequire } from "node:module";
import { join, dirname, resolve } from "node:path";
import { tmpdir } from "node:os";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const root = resolve(here, "../../../..");
const modules = resolve(process.argv[2]);
const require = createRequire(join(modules, "package.json"));
const esbuild = require(join(modules, ".pnpm/esbuild@0.25.12/node_modules/esbuild"));
const { JSDOM } = require("jsdom");

const out = join(mkdtempSync(join(tmpdir(), "markdown-")), "markdown.mjs");
await esbuild.build({
  entryPoints: [join(root, "clients/app/src/markdown.ts")],
  bundle: true, format: "esm", platform: "node", outfile: out, nodePaths: [modules], logLevel: "error"
});

// DOMPurify binds to the window that exists when it loads.
const { window } = new JSDOM("");
globalThis.window = window;
globalThis.document = window.document;
const md = await import(out);

// Must match `exists` in tests/markdown.rs.
const exists = (title) => !title.toLowerCase().includes("missing");
const corpus = JSON.parse(readFileSync(join(here, "corpus.json"), "utf8"));
const result = corpus.map(({ name, source }) => ({
  name,
  html: md.render(source, { exists }),
  linkTargets: [...md.linkTargets(source)],
  links: md.derivedFields(source).links,
  properties: md.properties(source)
}));
writeFileSync(join(here, "client.json"), JSON.stringify(result, null, 2) + "\n");

// Column layouts, which only the client and this crate render.
const columns = JSON.parse(readFileSync(join(here, "columns_corpus.json"), "utf8"));
writeFileSync(join(here, "columns_client.json"), JSON.stringify(columns.map(({ name, source }) => ({ name, html: md.render(source, { exists }) })), null, 2) + "\n");
