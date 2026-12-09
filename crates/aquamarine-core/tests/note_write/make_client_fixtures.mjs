// Runs the client's note write helpers over cases.json and writes
// client.json: `withSection` (clients/app/src/note_section.ts),
// `derivedFields` (markdown.ts), and `appended` and `renderTemplate`, which
// store.ts does not export and are taken from its source as written.
// Uses the main checkout's node_modules; run from the repository root:
//   node crates/aquamarine-core/tests/note_write/make_client_fixtures.mjs <node_modules>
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

const dir = mkdtempSync(join(tmpdir(), "note-write-"));
const bundle = async (file) => {
  const out = join(dir, file.replace(/\.ts$/, ".mjs"));
  await esbuild.build({
    entryPoints: [join(root, "clients/app/src", file)],
    bundle: true, format: "esm", platform: "node", outfile: out, nodePaths: [modules], logLevel: "error"
  });
  return import(out);
};

// DOMPurify binds to the window that exists when it loads.
const { window } = new JSDOM("");
globalThis.window = window;
globalThis.document = window.document;
const md = await bundle("markdown.ts");
const sections = await bundle("note_section.ts");

const store = readFileSync(join(root, "clients/app/src/store.ts"), "utf8");
const source = (pattern) => {
  const found = store.match(pattern);
  if (!found) throw new Error(`store.ts no longer has ${pattern}`);
  return esbuild.transformSync(found[0], { loader: "ts" }).code;
};
const appended = new Function(`${source(/^function appended\([\s\S]*?\n}\n/m)}; return appended;`)();
const renderTemplate = new Function(`${source(/^const renderTemplate = .*;$/m)}; return renderTemplate;`)();

const cases = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const result = {
  with_section: cases.with_section.map((c) => ({ name: c.name, out: sections.withSection(c.body, c.heading, c.text) })),
  appended: cases.appended.map((c) => ({ name: c.name, out: appended(c.body, c.text) })),
  derived: cases.derived.map((c) => {
    const d = md.derivedFields(c.body);
    return { name: c.name, category: d.category, date: d.date, tags: d.tags };
  }),
  template: cases.template.map((c) => ({ name: c.name, out: renderTemplate(c.body, c.title, c.date) }))
};
writeFileSync(join(here, "client.json"), JSON.stringify(result, null, 2) + "\n");
