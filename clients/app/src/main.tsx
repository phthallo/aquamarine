import "../../../app/assets/stylesheets/application.css";
import "./styles/app.css";
import "./styles/ui.css";
import { render } from "solid-js/web";
import { Store } from "./store";
import { Vault } from "./vault";
import { localFs } from "./platform";
import { App } from "./app";
import { ExtensionHost } from "./extensions/host";
import { note } from "./notify";

const store = Store.load(window.localStorage);
// The local Markdown mirror follows the store; the settings screen reaches
// it through the store.
store.vault = new Vault(store, localFs());
store.vault.addEventListener("change", () => store.changed());
if (store.vault.enabled) store.vault.watch();
store.subscribe(() => store.vault.schedule());
// A queued write the server refused is undone locally; say why.
store.addEventListener("refused", (e) => note((e as CustomEvent<string>).detail, "error"));
// Extensions start once the store is signed in to a workspace.
const extensions = new ExtensionHost(store, { fs: localFs() });
if (store.signedIn && store.hasWorkspace) extensions.load();

render(() => <App store={store} />, document.getElementById("app")!);

// Resync when the window comes back after a sleep or a long background.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && store.hasWorkspace) store.sync();
});
