// Chrome runs this as a service worker; Firefox loads api.js first from the
// manifest's scripts list.
if (typeof importScripts === "function") importScripts("api.js", "connection.js");

const MENU_ID = "aquamarine-capture";

ext.runtime.onInstalled.addListener(async () => {
  ext.contextMenus.create({ id: MENU_ID, title: "Send to Aquamarine", contexts: [ "selection", "link", "page" ] });
  await scheduleSync();
});

ext.runtime.onStartup?.addListener(scheduleSync);
ext.runtime.onStartup?.addListener(() => AquamarineTasks.forgetOld());

ext.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  await captureFromTab(tab, info.selectionText, info.linkUrl);
});

ext.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-page") return;
  const [ tab ] = await ext.tabs.query({ active: true, currentWindow: true });
  if (tab) await captureFromTab(tab);
});

ext.alarms.onAlarm.addListener(async (alarm) => {
  if (alarm.name === "sync") await sync();
});

// Opens the Task tab in place of /browser/start/<id> on the member's server,
// once that server says that the id is a task of theirs, or that this sign-in
// can't run tasks, which the Task tab then asks about. The address is only
// visible here through the permission for the server's own site.
ext.tabs.onUpdated.addListener(async (tabId, change) => {
  if (!change.url?.includes("/browser/start/")) return;
  const { server } = await AquamarineApi.settings();
  if (!server || !change.url.startsWith(`${server}/browser/start/`)) return;
  const id = change.url.slice(`${server}/browser/start/`.length).split(/[?#]/)[0];
  if (!AquamarineTasks.TASK_ID.test(id)) return;
  const task = await AquamarineTasks.look(id).catch((e) => e);
  if (task.code !== "scope_required" && (task.kind !== "browser_task" || task.state === "ended")) return;
  await ext.tabs.update(tabId, { url: `${ext.runtime.getURL("task.html")}#${id}` });
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // A script in a web page's tab has that page's address here.
  if (sender.id !== ext.runtime.id || !sender.url?.startsWith(ext.runtime.getURL(""))) return false;
  if (message?.type === "sync") {
    sync().then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (message?.type === "reschedule") {
    scheduleSync().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

async function captureFromTab(tab, selection, link) {
  const title = (tab?.title || link || "Untitled").trim();
  const url = link || tab?.url || "";
  try {
    const made = await AquamarineApi.createTask({ title: selection ? selection.trim().slice(0, 300) : title.slice(0, 300), notes: [ selection ? title : null, url ].filter(Boolean).join("\n") });
    // Grey when the capture waits for the server.
    await AquamarineApi.badge("+1", made ? "#1b6e45" : "#5d6067", "Aquamarine");
    setTimeout(() => sync(), 1500);
  } catch (e) {
    await AquamarineApi.showFailure(e);
  }
}

// The sync interval is a workspace preference, so the alarm follows it.
async function scheduleSync() {
  let minutes = 15;
  try {
    const me = await AquamarineApi.me();
    minutes = Number(me.account?.preferences?.sync_interval_minutes) || 15;
  } catch {}
  await ext.alarms.clear("sync");
  ext.alarms.create("sync", { periodInMinutes: Math.max(1, minutes) });
  await sync();
}

// Sends waiting captures, keeps today's plan and marks the toolbar icon when
// the inbox has items. One runs at a time, so a waiting capture is not sent twice.
let syncing = null;
function sync() {
  syncing ??= syncOnce().finally(() => { syncing = null; });
  return syncing;
}

async function syncOnce() {
  try {
    await AquamarineApi.flush();
    const today = await AquamarineApi.today();
    await AquamarineApi.save({ today, syncedAt: Date.now(), error: null });
    await AquamarineApi.showCount(today);
  } catch (e) {
    await AquamarineApi.save({ error: e.message });
    if (e.message !== "not_connected") await AquamarineApi.showFailure(e);
  }
}
