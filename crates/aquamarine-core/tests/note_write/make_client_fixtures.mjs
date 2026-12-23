// Runs the client's note write helpers over cases.json and writes
// client.json: `withSection` (clients/app/src/note_section.ts),
// `derivedFields` (markdown.ts), `journalEntry`, `withJournalEntry` and
// `withoutJournalEntry` (journal.ts), and `renderTemplate`, taken from
// store/shared.ts's source as written, since bundling the store pulls in the app.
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
    bundle: true, format: "esm", platform: "node", outfile: out, nodePaths: [modules], logLevel: "error",
    // Vite's `?url` import of the wasm file (wasm.ts): Node has no fetch for
    // files, so the bytes are read instead, which the wasm loader also takes.
    plugins: [{
      name: "url",
      setup(build) {
        build.onResolve({ filter: /\?url$/ }, (args) => ({
          path: resolve(args.resolveDir, args.path.replace(/\?url$/, "")),
          namespace: "url"
        }));
        build.onLoad({ filter: /.*/, namespace: "url" }, (args) => ({
          contents: `import { readFileSync } from "node:fs"; export default readFileSync(${JSON.stringify(args.path)});`,
          loader: "js"
        }));
      }
    }]
  });
  return import(out);
};

// DOMPurify binds to the window that exists when it loads.
const { window } = new JSDOM("");
globalThis.window = window;
globalThis.document = window.document;
const md = await bundle("markdown.ts");
const sections = await bundle("note_section.ts");
const journal = await bundle("journal.ts");

const store = readFileSync(join(root, "clients/app/src/store/shared.ts"), "utf8");
const source = (pattern) => {
  const found = store.match(pattern);
  if (!found) throw new Error(`store/shared.ts no longer has ${pattern}`);
  return esbuild.transformSync(found[1], { loader: "ts" }).code;
};
const renderTemplate = new Function(`${source(/^export (const renderTemplate = .*;)$/m)}; return renderTemplate;`)();

// The entry is written at `at` (hour, minute, second) on a UTC clock.
const withEntry = (c, byStamp) => {
  const at = new Date(Date.UTC(2026, 11, 19, ...c.at));
  return journal.withJournalEntry(c.body, journal.journalEntry(at, c.text, c.body, "UTC", c.author), { byStamp });
};

const cases = JSON.parse(readFileSync(join(here, "cases.json"), "utf8"));
const result = {
  with_section: cases.with_section.map((c) => ({ name: c.name, out: sections.withSection(c.body, c.heading, c.text) })),
  derived: cases.derived.map((c) => {
    const d = md.derivedFields(c.body);
    return { name: c.name, category: d.category, date: d.date, tags: d.tags };
  }),
  template: cases.template.map((c) => ({ name: c.name, out: renderTemplate(c.body, c.title, c.date) })),
  journal: cases.journal.map((c) => ({ name: c.name, out: withEntry(c, false) })),
  journal_by_stamp: cases.journal_by_stamp.map((c) => ({ name: c.name, out: withEntry(c, true) })),
  without_journal: cases.without_journal.map((c) => ({ name: c.name, out: journal.withoutJournalEntry(c.body, c.entry) }))
};
writeFileSync(join(here, "client.json"), JSON.stringify(result, null, 2) + "\n");
