// People, Recipes and Study in the demo: the same host and code as in the app, from
// this build instead of the server's index. The page's policy allows no code
// from text and no blob workers, so they run in the page itself.
// Loaded when an extension's screen first shows (main.tsx).
import { ExtensionHost } from "../extensions/host";
import { inlineFrame, type FrameFactory } from "../extensions/frame_host";
import { keepCopyInStorage } from "../extensions/record_copy";
import { inlineSandbox } from "../extensions/sandbox";
import type { Store } from "../store";
import people from "../../../../community/people/manifest.json";
import recipes from "../../../../community/recipes/manifest.json";
import study from "../../../../community/study/manifest.json";
import runPeople from "../../../../community/people/main.js?extension";
import runRecipes from "../../../../community/recipes/main.js?extension";
import runStudy from "../../../../community/study/main.js?extension";

const EXTENSIONS = [{ manifest: people, run: runPeople }, { manifest: recipes, run: runRecipes },
  // Without its cards, which read notes.
  { manifest: { ...study, parts: {} }, run: runStudy }];

// An extension's own style sheet, which a sandboxed frame gets from its host.
const frame: FrameFactory = (kind, ownCss) => {
  const made = inlineFrame(kind);
  const style = document.createElement("style");
  made.el.prepend(style);
  return { ...made, post: (m) => { style.textContent = ownCss?.() ?? ""; made.post(m); } };
};

export function startExtensions(store: Store) {
  const write = (name: string, id: string, value: string) => store.write(`${name}:${store.accountId}:${id}`, value);
  for (const { manifest } of EXTENSIONS) {
    write("ext", manifest.id, JSON.stringify({ manifest, code: "", official: true }));
    write("ext_token", manifest.id, `demo-ext-${manifest.id}`);
    write("ext_registered", manifest.id, manifest.version);
    write("ext_scopes", manifest.id, JSON.stringify(manifest.scopes));
  }
  keepCopyInStorage(store);
  const host = new ExtensionHost(store, {
    sandbox: (_code, init) => inlineSandbox(EXTENSIONS.find((e) => e.manifest.id === init.manifest.id)!.run, init),
    frame
  });
  return host.load();
}
