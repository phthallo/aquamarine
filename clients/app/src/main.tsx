import "./styles/application.css";
import "./styles/app.css";
import "./styles/ui.css";
import { render } from "solid-js/web";
import { Store } from "./store";
import { Vault } from "./vault";
import { clientKind, inTauri, inTauriMobile, localFs } from "./platform";
import { adoptPathRoute, fitViewport, followAccountPath, pathAccount, showFlash } from "./web_boot";
import { App } from "./app";
import { ExtensionHost } from "./extensions/host";
import { watchAutoEnable } from "./extensions/auto_enable";
import { watchDeviceWorkflows } from "./device_workflows";
import { watchReminders } from "./reminder_alerts";
import { note } from "./notify";
import { askCrashQuestion } from "./crash_question";
import { saveOnClose } from "./save_on_close";
import { confirm } from "./screens/confirm";
import { onError, watchErrors } from "./diagnostics";
import { watchKeyboardInset } from "./ui/keyboard-inset";
import { watchTrayStatus } from "./tray_status";
import { reloadWith, watchMissingChunks } from "./chunks";

watchErrors();
watchMissingChunks();
fitViewport();
watchKeyboardInset();
// The desktop app's launcher window runs the same files with a store of
// its own, and no workspace folder, extensions, device workflows or task
// reminders: those run once, in the main window.
const launcher = inTauri() && (await import("@tauri-apps/api/window")).getCurrentWindow().label === "launcher";
const DEVICE_NAMES = { web: "Web browser", desktop: "Desktop app", android: "Android app" } as const;
const store = await Store.open(window.localStorage, { account: inTauri() ? null : pathAccount(), ownOutbox: launcher, deviceName: DEVICE_NAMES[clientKind()] });
reloadWith({ serverVersion: () => store.api.serverVersion(), save: () => store.saveNow(true) });
if (launcher) await bootLauncher(store);
else await bootApp(store);

// Crash reports, for a person who agreed: what earlier runs kept is sent
// once the person is known, then this run's panics and errors are kept for
// the next start. Loaded apart so the app does not wait for its WebAssembly.
async function startCrashReports(store: Store) {
  const [crashes, queue] = await Promise.all([import("./crash_report"), import("./crash_queue")]);
  const earlier = new Set(queue.crashReports().waiting.map((r) => r.id));
  crashes.watchCrashes({ consent: () => store.diagnosticsConsent, pagesSealed: () => store.pagesSealed });
  onError(crashes.capture);
  const panics = await crashes.pendingPanics();
  const ready = () => store.signedIn && store.hasWorkspace && store.me != null;
  if (!ready()) await new Promise<void>((resolve) => { const stop = store.subscribe(() => { if (ready()) { stop(); resolve(); } }); });
  // Turned off on another device: nothing kept here is sent.
  if (store.diagnosticsConsent !== "granted") queue.clearWaiting();
  askCrashQuestion(store, queue.CRASH_QUESTION);
  await crashes.sendWaiting((report) => store.api.sendCrashReport(report), earlier);
  crashes.keepPanics(panics);
}

// Fetches the note editor while the browser is idle once signed in, so the
// first note opened does not wait for it. Notes open in edit mode, so this is
// the rich editor. A failure is left for the open itself to report.
async function preloadEditor(store: Store) {
  const ready = () => store.signedIn && store.hasWorkspace;
  if (!ready()) await new Promise<void>((resolve) => { const stop = store.subscribe(() => { if (ready()) { stop(); resolve(); } }); });
  const load = () => { import("./screens/rich_editor").catch(() => {}); };
  if (typeof requestIdleCallback === "function") requestIdleCallback(load, { timeout: 10_000 });
  else setTimeout(load, 2000);
}

async function bootLauncher(store: Store) {
  const { Launcher, launcherTab, tauriBridge } = await import("./screens/launcher");
  void saveOnClose(store, () => confirm("Quit and lose unsaved changes?", {
    body: "Some changes aren't saved on this device yet.",
    action: "Quit anyway", cancel: "Keep open", danger: true
  }));
  store.vault = new Vault(store, null);
  store.addEventListener("refused", (e) => note((e as CustomEvent<string>).detail, "error"));
  store.addEventListener("outbox-at-risk", () => note("Couldn't save unsent changes on this device. Keep the app open until they sync.", "error"));
  render(() => <Launcher store={store} bridge={tauriBridge()} tab={launcherTab(location.hash)} />, document.getElementById("app")!);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store.hasWorkspace) store.sync();
  });
}

async function bootApp(store: Store) {
  if (!inTauri()) store.subscribe(() => followAccountPath(store.accountId));
  void saveOnClose(store, () => confirm("Quit and lose unsaved changes?", {
    body: "Some changes aren't saved on this device yet.",
    action: "Quit anyway", cancel: "Keep open", danger: true
  }));
  if (inTauriMobile()) void import("./android").then((m) => m.watchAndroid(() => store.pref("start_page") || "today"));
  // The local Markdown mirror follows the store; the settings screen reaches
  // it through the store.
  // A second copy of the desktop app (a dev build beside the installed one)
  // has the first one's folder path; two mirrors of one folder would each
  // apply the other's writes as folder edits. It runs without the folder.
  const firstCopy = !inTauri() || (await import("@tauri-apps/api/core").then(({ invoke }) => invoke<boolean>("first_instance")).catch(() => true)) !== false;
  store.vault = new Vault(store, firstCopy ? localFs() : null);
  store.vault.addEventListener("change", () => store.changed());
  if (store.vault.enabled) store.vault.watch();
  store.subscribe(() => store.vault.schedule());
  // A queued write the server refused is undone locally; say why.
  store.addEventListener("refused", (e) => note((e as CustomEvent<string>).detail, "error"));
  // Refused for want of an encryption key: point at where the device is approved.
  store.addEventListener("refused-locked", (e) =>
    note((e as CustomEvent<string>).detail, "error", { label: "Open settings", run: () => { window.location.hash = "#/settings/encryption"; } }));
  store.addEventListener("outbox-at-risk", () => note("Couldn't save unsent changes on this device. Keep the app open until they sync.", "error"));
  // Extensions start once the store is signed in to a workspace.
  const extensions = new ExtensionHost(store, { fs: localFs(), autoUpdate: true });
  watchAutoEnable(extensions);
  watchDeviceWorkflows(store);
  watchReminders(store);
  if (store.signedIn && store.hasWorkspace) extensions.load();
  watchTrayStatus(store);
  void startCrashReports(store);

  if (!inTauri()) adoptPathRoute();
  render(() => <App store={store} />, document.getElementById("app")!);
  if (!inTauri()) showFlash();
  void preloadEditor(store);

  // Resync when the window comes back after a sleep or a long background.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store.hasWorkspace) store.sync();
  });
}
