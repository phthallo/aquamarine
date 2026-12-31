import "./styles/application.css";
import "./styles/brand-buttons.css";
import "./styles/app.css";
import "./styles/ui.css";
import { render } from "solid-js/web";
import { Store } from "./store";
import { clientKind, desktopKeys, inTauri, inTauriMobile, localFs } from "./platform";
import { adoptPathRoute, fitViewport, followAccountPath, pathAccount, showFlash } from "./web_boot";
import { App } from "./app";
import { watchReminders } from "./reminder_alerts";
import { watchPush } from "./push_state";
import { notice } from "./notify";
import { startEink } from "./eink_auto";
import { saveOnClose } from "./save_on_close";
import { confirm } from "./screens/confirm";
import { onError, watchErrors } from "./diagnostics";
import { watchKeyboardInset } from "./ui/keyboard-inset";
import { watchAndroidInsets } from "./android_insets";
import { catchStrayDrops } from "./stray_drops";
import { watchTrayStatus } from "./tray_status";
import { reloadWith, watchMissingChunks } from "./chunks";
import { preloadRoutes } from "./screens/routes";
import { preloadSavedPanes } from "./screens/widgets";
import { registerOfflineShell } from "./offline_shell";
import { startVoice } from "./voice_on";

watchErrors();
watchMissingChunks();
registerOfflineShell();
fitViewport();
if (inTauriMobile()) watchAndroidInsets();
watchKeyboardInset();
if (!inTauri() || (desktopKeys() && /Linux/.test(navigator.userAgent))) startVoice();
catchStrayDrops();
// The desktop app's launcher window runs the same files with a store of
// its own, and no workspace folder, extensions, device workflows or task
// reminders: those run once, in the main window.
const launcher = inTauri() && (await import("@tauri-apps/api/window")).getCurrentWindow().label === "launcher";
const DEVICE_NAMES = { web: "Web browser", desktop: "Desktop app", android: "Android app" } as const;
const store = await Store.open(window.localStorage, { account: inTauri() ? null : pathAccount(), ownOutbox: launcher, deviceName: DEVICE_NAMES[clientKind()] });
reloadWith({ serverVersion: () => store.api.serverVersion(), save: () => store.saveNow(true), holdsDraft: () => store.holdsDraft });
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
  await crashes.sendWaiting((report) => store.api.sendCrashReport(report), earlier);
  crashes.keepPanics(panics);
}

// Fetches the note editor while the browser is idle once signed in, so the
// first note opened does not wait for it. Notes open in edit mode, so this is
// the rich editor. A failure is left for the open itself to report.
async function preloadEditor(store: Store) {
  const ready = () => store.signedIn && store.hasWorkspace;
  if (!ready()) await new Promise<void>((resolve) => { const stop = store.subscribe(() => { if (ready()) { stop(); resolve(); } }); });
  import("./screens/rich_editor").catch(() => {});
}

// The shell loads the notifications panel, the project editor, the AI answer
// and the anchored AI of wide windows apart from the startup scripts;
// fetched while idle, they open at once. A failure is left for the open.
function preloadPanels(store: Store) {
  if (!store.signedIn || !store.hasWorkspace) return;
  import("./screens/notifications").catch(() => {});
  import("./screens/projects").catch(() => {});
  if (store.aiEnabled) {
    import("./screens/ai_answer").catch(() => {});
    import("./screens/ai_anchored").catch(() => {});
  }
}

// Runs `then` once the store has lists, from this device's copy or the
// first refresh, or can't get them. The browser is idle while it waits for
// the lists, so anything fetched on idle before then shares a slow network
// with them.
function afterFirstLists(store: Store, then: () => void) {
  let started = false;
  const start = () => {
    if (started) return;
    started = true;
    stop();
    then();
  };
  const settled = () => store.me != null || store.offline || !store.signedIn || !store.hasWorkspace;
  const stop = store.subscribe(() => { if (settled()) start(); });
  setTimeout(start, 15_000);
  if (settled()) start();
}

function whenIdle(then: () => void) {
  if (typeof requestIdleCallback === "function") requestIdleCallback(then, { timeout: 10_000 });
  else setTimeout(then, 2000);
}

// The start page's screen loads with the app, and the usual ones after the
// first lists, so switching to them does not wait for the network.
function preloadScreens(store: Store) {
  preloadRoutes([location.hash.replace(/^#\/?/, "") || store.pref("start_page") || "today"]);
  preloadSavedPanes(store);
  afterFirstLists(store, () => whenIdle(() => preloadRoutes(["today", "tasks", "calendar", "settings"])));
}

// Extensions start once the store is signed in to a workspace.
async function startExtensions(store: Store) {
  const [{ ExtensionHost }, { watchAutoEnable }, { takeFromBrowser }] = await Promise.all([import("./extensions/host"), import("./extensions/auto_enable"), import("./from_browser")]);
  const extensions = new ExtensionHost(store, { fs: localFs(), autoUpdate: true });
  watchAutoEnable(extensions);
  takeFromBrowser(store);
  if (store.signedIn && store.hasWorkspace) extensions.load();
}

async function bootLauncher(store: Store) {
  const { Launcher, launcherTab, tauriBridge } = await import("./screens/launcher");
  void saveOnClose(store, () => confirm("Quit and lose unsaved changes?", {
    body: "Some changes or files aren't saved yet.",
    action: "Quit anyway", cancel: "Keep open", danger: true
  }));
  store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
  store.addEventListener("outbox-at-risk", () => notice({ kind: "failed", text: "Couldn't save unsent changes on this device. Keep the app open until they sync." }));
  render(() => <Launcher store={store} bridge={tauriBridge()} tab={launcherTab(location.hash)} />, document.getElementById("app")!);
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store.hasWorkspace) store.sync();
  });
}

async function bootApp(store: Store) {
  if (!inTauri()) store.subscribe(() => followAccountPath(store.accountId));
  void saveOnClose(store, () => confirm("Quit and lose unsaved changes?", {
    body: "Some changes or files aren't saved yet.",
    action: "Quit anyway", cancel: "Keep open", danger: true
  }));
  if (inTauriMobile()) void import("./android").then((m) => m.watchAndroid(() => store.pref("start_page") || "today", store));
  else startEink(false);
  // The local Markdown mirror follows the store; the settings screen reaches
  // it through the store. A browser has no folder access and no mirror.
  // A second copy of the desktop app (a dev build beside the installed one)
  // has the first one's folder path; two mirrors of one folder would each
  // apply the other's writes as folder edits. It runs without the folder.
  const firstCopy = !inTauri() || (await import("@tauri-apps/api/core").then(({ invoke }) => invoke<boolean>("first_instance")).catch(() => true)) !== false;
  const fs = firstCopy ? localFs() : null;
  if (fs) {
    const { Vault } = await import("./vault");
    const vault = new Vault(store, fs);
    store.vault = vault;
    vault.addEventListener("change", () => store.changed());
    if (vault.enabled) vault.watch();
    store.subscribe(() => vault.schedule());
  }
  // A queued write the server refused is undone locally; say why.
  store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
  // Refused for want of an encryption key: point at where the device is approved.
  store.addEventListener("refused-locked", (e) =>
    notice({ kind: "failed", text: (e as CustomEvent<string>).detail, action: { label: "Open settings", run: () => { window.location.hash = "#/settings/encryption"; } } }));
  // Device runs start after the first sync, so this loads apart from the
  // startup scripts.
  void import("./device_workflows").then((m) => m.watchDeviceWorkflows(store));
  watchReminders(store);
  watchTrayStatus(store);
  void startCrashReports(store);

  if (!inTauri()) adoptPathRoute();
  preloadScreens(store);
  render(() => <App store={store} />, document.getElementById("app")!);
  if (!inTauri()) showFlash();
  afterFirstLists(store, () => {
    watchPush(store);
    void startExtensions(store);
    whenIdle(() => {
      void preloadEditor(store);
      preloadPanels(store);
      void import("./ink/waiting").then((m) => m.sendWaiting(store)).catch(() => {});
    });
  });

  // Resync when the window comes back after a sleep or a long background.
  document.addEventListener("visibilitychange", () => {
    if (!document.hidden && store.hasWorkspace) store.sync();
  });
}
