// demo.html's entry, served at /demo: the app on DemoBackend, signed in to
// a workspace that exists only in this browser. It starts none of what
// main.tsx starts that talks to a server or the device: the service
// worker, crash reports, extensions, device workflows, reminders and the
// reload on a new server version.
import "../styles/application.css";
import "../styles/brand-buttons.css";
import "../styles/app.css";
import "../styles/ui.css";
import "./demo.css";
import { render } from "solid-js/web";
import { Store } from "../store";
import { Vault } from "../vault";
import { App } from "../app";
import { notice } from "../notify";
import { startEink } from "../eink_auto";
import { fitViewport } from "../web_boot";
import { watchErrors } from "../diagnostics";
import { watchKeyboardInset } from "../ui/keyboard-inset";
import { DemoBackend } from "./backend";
import { DemoShell } from "./demo_bar";
import { prefixedStorage } from "./storage";

watchErrors();
fitViewport();
watchKeyboardInset();
const local = prefixedStorage(window.localStorage);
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
const store = await Store.open(local, { fetch: backend.fetch, session, account: backend.account, deviceName: "Demo" });
store.vault = new Vault(store, null);
store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
startEink(false);
render(() => (
  <DemoShell store={store} backend={backend} session={session}>
    <App store={store} />
  </DemoShell>
), document.getElementById("app")!);
document.addEventListener("visibilitychange", () => {
  if (!document.hidden) store.sync();
});
