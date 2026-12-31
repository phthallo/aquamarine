// demo.html's entry, served at /demo: the app on DemoBackend, signed in to
// a workspace that exists only in this browser. It starts none of what
// main.tsx starts that talks to a server or the device: the service
// worker, crash reports, device workflows, reminders and the reload on a new
// server version. Its extensions are part of its build.
import "../styles/application.css";
import "../styles/brand-buttons.css";
import "../styles/app.css";
import "../styles/ui.css";
import "./demo.css";
import { render } from "solid-js/web";
import { Store } from "../store";
import { App } from "../app";
import { notice } from "../notify";
import { startEink } from "../eink_auto";
import { fitViewport } from "../web_boot";
import { watchErrors } from "../diagnostics";
import { watchKeyboardInset } from "../ui/keyboard-inset";
import { markDemo } from "../extensions/hosts";
import { keptViewsKey } from "../extensions/kept_views";
import { description as people } from "../../../../community/people/manifest.json";
import { description as recipes } from "../../../../community/recipes/manifest.json";
import { description as study } from "../../../../community/study/manifest.json";
import { DEMO_EXTENSIONS, DemoBackend } from "./backend";
import { keptCollections } from "./collections";
import { NOT_KEPT } from "./files";
import { DemoShell } from "./demo_bar";
import { openDemoStorage, prefixedStorage } from "./storage";
import { storageOutbox } from "../outbox_db";
import { keepDeviceKeysInMemory } from "../device_key";

let started = false;
const local = await openDemoStorage();
// What the app keeps in localStorage by name (open folders, views, recent
// items) goes to the demo's storage too, so the demo never changes the
// real app's.
Object.defineProperty(window, "localStorage", { value: local, configurable: true });
keepDeviceKeysInMemory();
watchErrors();
fitViewport();
watchKeyboardInset();
const session = prefixedStorage(window.sessionStorage);
const backend = new DemoBackend(local);
// As web_boot.js signs the web app in. The address is never fetched: the
// backend answers every request made through it.
local.setItem("server", `${location.origin}/demo`);
local.setItem("token", "demo");
local.setItem("needs_profile", "false");
// After "Start over" the workspace is a new one, so the app's copy of the
// last one, whose records are gone, is dropped.
if (local.getItem("account") !== backend.account) {
  local.removeItem("snapshot");
  local.setItem("cursor", "0");
  local.setItem("account", backend.account);
}
// A note that links one of the extensions' records is answered once they run,
// so the link has the record's name and icon from the start.
const named = (text: string | null | undefined) => !!text && DEMO_EXTENSIONS.some((name) => text.includes(`](aquamarine:${name}/`));
const fetchNote: typeof backend.fetch = async (input, init) => {
  const answer = await backend.fetch(input, init);
  if (!started && /\/pages\/[^/?]+$/.test(String(input)) && named(await answer.clone().text())) await start();
  return answer;
};
// Unsent writes stay with the rest of the demo's storage, never in the
// real app's outbox database.
const store = await Store.open(local, { fetch: fetchNote, session, account: backend.account, deviceName: "Demo", outbox: storageOutbox(local) });
store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
// A file the demo doesn't keep leaves nothing in the note.
backend.addEventListener("filerefused", (e) => {
  store.attachments.discard((e as CustomEvent<string>).detail);
  notice({ kind: "failed", text: NOT_KEPT });
});
markDemo(store);
// The extensions, as their last run on this device would have left them, so
// the sidebar draws them. Their host and code load when a screen shows one.
if (!local.getItem(keptViewsKey(backend.account))) {
  const ids = JSON.stringify(DEMO_EXTENSIONS);
  local.setItem(`ext_installed:${backend.account}`, ids);
  local.setItem(`ext_enabled:${backend.account}`, ids);
  local.setItem(keptViewsKey(backend.account), JSON.stringify([
    { about: people, extensionId: "people", id: "people", name: "People", icon: "users", wide: false, listing: { collection: "people", name: "People", icon: "users", form: { singular: "person", path: "new" } } },
    { about: recipes, extensionId: "recipes", id: "recipes", name: "Recipes", icon: "chef-hat", wide: false, listing: { collection: "recipes", name: "Recipes", icon: "chef-hat", form: { singular: "recipe", path: "new" } } },
    { about: study, extensionId: "study", id: "study", name: "Study", icon: "graduation-cap", wide: false }
  ]));
}
if (!local.getItem(store.copyKey("own_collections"))) local.setItem(store.copyKey("own_collections"), keptCollections());
const start = () => {
  started = true;
  return import("./extensions").then((m) => m.startExtensions(store)).catch(() => { started = false; });
};
function startShown() {
  if (started || !(/^#\/(collections|ext\/|settings\/extensions)/.test(location.hash) || /"(ext[:/]|collections)/.test(JSON.stringify(store.preferences.layout ?? null)))) return;
  void start();
}
startShown();
window.addEventListener("hashchange", startShown);
store.subscribe(startShown);
const [, shownNote] = location.hash.match(/^#\/page\/(.+)/) ?? [];
if (!started && shownNote && named(store.pages.get(shownNote)?.body)) await start();
startEink(false);
render(() => (
  <DemoShell store={store} backend={backend} session={session}>
    <App store={store} />
  </DemoShell>
), document.getElementById("app")!);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) store.sync();
});
