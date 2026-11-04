import "../../../app/assets/stylesheets/application.css";
import "./styles/app.css";
import "./styles/ui.css";
import { render } from "solid-js/web";
import { Store } from "./store";
import { Vault } from "./vault.js";
import { localFs } from "./platform.js";
import { App } from "./app";

const store = Store.load(window.localStorage);
// The local Markdown mirror follows the store; the settings screen reaches
// it through the store.
store.vault = new Vault(store, localFs());
store.vault.addEventListener("change", () => store.changed());
if (store.vault.enabled) store.vault.watch();
store.subscribe(() => store.vault.schedule());

render(() => <App store={store} />, document.getElementById("app")!);

// Resync when the window comes back after a sleep or a long background.
document.addEventListener("visibilitychange", () => {
  if (!document.hidden && store.hasWorkspace) store.sync();
});
