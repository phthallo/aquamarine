// Chrome runs this as a service worker; Firefox loads api.js first from the
// manifest's scripts list.
if (typeof importScripts === "function") importScripts("api.js");

const MENU_ID = "aquamarine-capture";

ext.runtime.onInstalled.addListener(async () => {
  ext.contextMenus.create({ id: MENU_ID, title: "Send to Aquamarine", contexts: [ "selection", "link", "page" ] });
  await scheduleSync();
});

ext.runtime.onStartup?.addListener(scheduleSync);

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

ext.runtime.onMessage.addListener((message, _sender, sendResponse) => {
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
    await AquamarineApi.createTask({ title: selection ? selection.trim().slice(0, 300) : title.slice(0, 300), notes: [ selection ? title : null, url ].filter(Boolean).join("\n") });
    await setBadge("+1", "#1f7a4d");
    setTimeout(() => sync(), 1500);
  } catch (e) {
    await setBadge("!", "#b4232c");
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

// Pulls the change feed, keeps the cursor, and shows the inbox count on the badge.
async function sync() {
  const { cursor } = await AquamarineApi.settings();
  try {
    const feed = await AquamarineApi.changes(cursor);
    const today = await AquamarineApi.today();
    await AquamarineApi.save({ cursor: feed.cursor, today, syncedAt: Date.now(), error: null });
    await setBadge(today.inbox_count ? String(today.inbox_count) : "", "#e66c27");
  } catch (e) {
    await AquamarineApi.save({ error: e.message });
    if (e.message !== "not_connected") await setBadge("!", "#b4232c");
  }
}

async function setBadge(text, color) {
  await ext.action.setBadgeBackgroundColor({ color });
  await ext.action.setBadgeText({ text });
}
