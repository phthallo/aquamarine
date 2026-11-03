const { app, BrowserWindow, Tray, Menu, Notification, globalShortcut, ipcMain, nativeImage, session, shell } = require("electron");
const path = require("node:path");
const fs = require("node:fs");

// The window loads the web app itself, so sign-in, workspaces and settings
// are the same as in a browser. The API is called with that session's cookies.
const settingsPath = () => path.join(app.getPath("userData"), "settings.json");
let settings = { server: "" };
let mainWindow, captureWindow, setupWindow, tray;
let syncTimer;
let lastInboxCount = null;

function loadSettings() {
  try {
    settings = { ...settings, ...JSON.parse(fs.readFileSync(settingsPath(), "utf8")) };
  } catch {}
  if (process.env.AQUATIC_SERVER) settings.server = process.env.AQUATIC_SERVER;
}

function saveSettings() {
  fs.mkdirSync(path.dirname(settingsPath()), { recursive: true });
  fs.writeFileSync(settingsPath(), JSON.stringify(settings));
}

const icon = () => nativeImage.createFromPath(path.join(__dirname, "icon.png"));

function openSetup() {
  if (setupWindow) return setupWindow.focus();
  setupWindow = new BrowserWindow({
    width: 440, height: 260, resizable: false, icon: icon(), title: "Aquatic",
    webPreferences: { preload: path.join(__dirname, "preload.js") }
  });
  setupWindow.setMenuBarVisibility(false);
  setupWindow.loadFile("setup.html");
  setupWindow.on("closed", () => { setupWindow = null; });
}

function openMain() {
  if (mainWindow) return mainWindow.show();
  mainWindow = new BrowserWindow({
    width: 1200, height: 800, minWidth: 375, minHeight: 500, icon: icon(), title: "Aquatic",
    webPreferences: { preload: path.join(__dirname, "preload.js") }
  });
  mainWindow.setMenuBarVisibility(false);
  mainWindow.loadURL(settings.server);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (url.startsWith(settings.server)) return { action: "allow" };
    shell.openExternal(url);
    return { action: "deny" };
  });
  mainWindow.on("close", (event) => {
    if (!app.quitting) { event.preventDefault(); mainWindow.hide(); }
  });
  mainWindow.on("closed", () => { mainWindow = null; });
}

function openCapture() {
  if (captureWindow) { captureWindow.show(); captureWindow.focus(); return; }
  captureWindow = new BrowserWindow({
    width: 520, height: 150, frame: false, alwaysOnTop: true, resizable: false, skipTaskbar: true, icon: icon(),
    webPreferences: { preload: path.join(__dirname, "preload.js") }
  });
  captureWindow.loadFile("capture.html");
  captureWindow.on("blur", () => captureWindow?.hide());
  captureWindow.on("closed", () => { captureWindow = null; });
}

// The current workspace is the first path segment of the main window's URL.
function currentAccountId() {
  try {
    const url = new URL(mainWindow?.webContents.getURL() || settings.server);
    const [ first ] = url.pathname.split("/").filter(Boolean);
    return first && /^[0-9a-f-]{36}$/.test(first) ? first : null;
  } catch {
    return null;
  }
}

async function api(method, pathname, body) {
  const headers = { Accept: "application/json" };
  const account = currentAccountId();
  if (account) headers["X-Aquatic-Account"] = account;
  if (body) headers["Content-Type"] = "application/json";
  const response = await session.defaultSession.fetch(`${settings.server}/api/v1${pathname}`, {
    method, headers, body: body ? JSON.stringify(body) : undefined, credentials: "include"
  });
  if (response.status === 401) throw new Error("unauthorized");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || `http_${response.status}`);
  return data;
}

async function sync() {
  try {
    const [ me, today ] = await Promise.all([ api("GET", "/me"), api("GET", "/today") ]);
    tray?.setToolTip(today.inbox_count ? `Aquatic: ${today.inbox_count} in inbox` : "Aquatic");
    if (lastInboxCount !== null && today.inbox_count > lastInboxCount && me.account.preferences.notify_desktop !== false) {
      new Notification({ title: "Aquatic", body: `${today.inbox_count - lastInboxCount} new in inbox`, icon: icon() }).show();
    }
    lastInboxCount = today.inbox_count;
    scheduleSync(Number(me.account.preferences.sync_interval_minutes) || 15);
  } catch {
    scheduleSync(5);
  }
}

function scheduleSync(minutes) {
  clearTimeout(syncTimer);
  syncTimer = setTimeout(sync, minutes * 60 * 1000);
}

function buildTray() {
  tray = new Tray(icon().resize({ width: 22, height: 22 }));
  tray.setToolTip("Aquatic");
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: "Open Aquatic", click: () => mainWindow ? mainWindow.show() : openMain() },
    { label: "Quick capture", accelerator: "CommandOrControl+Shift+Space", click: openCapture },
    { type: "separator" },
    { label: "Change server", click: openSetup },
    { label: "Quit", click: () => { app.quitting = true; app.quit(); } }
  ]));
  tray.on("click", () => mainWindow ? mainWindow.show() : openMain());
}

ipcMain.handle("settings:get", () => settings);
ipcMain.handle("settings:server", async (_event, server) => {
  settings.server = server.replace(/\/+$/, "");
  saveSettings();
  setupWindow?.close();
  if (mainWindow) mainWindow.loadURL(settings.server); else openMain();
  sync();
  return settings;
});
ipcMain.handle("capture", async (_event, text) => {
  const result = await api("POST", "/captures", { text, source: "desktop" });
  sync();
  return result;
});
ipcMain.handle("capture:close", () => captureWindow?.hide());

// Test runs point this at a scratch directory so they never touch real settings.
if (process.env.AQUATIC_DATA_DIR) app.setPath("userData", process.env.AQUATIC_DATA_DIR);
app.aquatic = { openCapture, sync };

app.whenReady().then(() => {
  loadSettings();
  buildTray();
  globalShortcut.register("CommandOrControl+Shift+Space", openCapture);
  if (settings.server) { openMain(); sync(); } else openSetup();
});

app.on("before-quit", () => { app.quitting = true; });
app.on("window-all-closed", () => {});
