import "../../../app/assets/stylesheets/application.css";
import "./styles/app.css";
import "./styles/ui.css";
import { Store } from "./store";
import { replace } from "./dom.js";
import { setupScreen, signInScreen, profileScreen, workspacesScreen } from "./screens/gate.js";
import { shell } from "./screens/shell.js";
import { Vault } from "./vault.js";
import { localFs } from "./platform.js";

const store = Store.load(window.localStorage);
// The local Markdown mirror follows the store; the settings screen reaches
// it through the store.
store.vault = new Vault(store, localFs());
store.vault.addEventListener("change", () => store.changed());
if (store.vault.enabled) store.vault.watch();
const root = document.getElementById("app");

let current = null;

// Which screen the app is on follows the store's state, in the order a new
// install walks through it: server, sign-in, profile, workspace, then the app.
function screenFor() {
  if (!store.connected) return "setup";
  if (!store.signedIn) return "signin";
  if (store.needsProfile) return "profile";
  if (!store.hasWorkspace) return "workspaces";
  return "shell";
}

function render() {
  applyTheme();
  const next = screenFor();
  if (next === current?.name) {
    current.update?.();
    return;
  }
  current?.dispose?.();
  for (const open of document.querySelectorAll("dialog[open]")) {
    open.close();
    open.remove();
  }
  const build = { setup: setupScreen, signin: signInScreen, profile: profileScreen, workspaces: workspacesScreen, shell }[next];
  current = { name: next, ...build(store) };
  replace(root, current.el);
}

function applyTheme() {
  const doc = document.documentElement;
  doc.dataset.theme = store.pref("theme");
  doc.dataset.accent = store.pref("accent");
  doc.dataset.font = store.pref("font");
  doc.dataset.density = store.pref("density");
}

store.subscribe(render);
store.subscribe(() => store.vault.schedule());
render();

// Resync when the window comes back after a sleep or a long background.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && store.hasWorkspace) store.sync();
});
