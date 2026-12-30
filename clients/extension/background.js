// Chrome runs this as a service worker; Firefox loads api.js first from the
// manifest's scripts list.
if (typeof importScripts === "function") importScripts("api.js", "connection.js");

const MENU_ID = "aquamarine-capture";

ext.runtime.onInstalled.addListener(async () => {
  ext.contextMenus.create({ id: MENU_ID, title: "Send to Aquamarine", contexts: [ "selection", "link", "page", "image" ] });
  await scheduleSync();
});

ext.runtime.onStartup?.addListener(scheduleSync);
ext.runtime.onStartup?.addListener(() => AquamarineTasks.forgetOld());

ext.contextMenus.onClicked.addListener(async (info, tab) => {
  if (info.menuItemId !== MENU_ID) return;
  await askForScripting();
  await captureFromTab(tab, info);
});

ext.commands.onCommand.addListener(async (command) => {
  if (command !== "capture-page") return;
  const asked = askForScripting();
  const [ tab ] = await ext.tabs.query({ active: true, currentWindow: true });
  await asked;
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
  // A sealed task's key, which the app puts in the fragment.
  const [ secret = "" ] = change.url.match(/(?<=#)[A-Za-z0-9_-]{43}$/) ?? [];
  if (!AquamarineTasks.TASK_ID.test(id)) return;
  const task = await AquamarineTasks.look(id).catch((e) => e);
  if (task.code !== "scope_required" && (task.kind !== "browser_task" || task.state === "ended")) return;
  await ext.tabs.update(tabId, { url: `${ext.runtime.getURL("task.html")}#${id}${secret && `.${secret}`}` });
});

ext.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // A script in a web page's tab has that page's address here.
  if (sender.id !== ext.runtime.id || !sender.url?.startsWith(ext.runtime.getURL(""))) return false;
  if (message?.type === "sync") {
    sync().then(() => sendResponse({ ok: true })).catch((e) => sendResponse({ ok: false, error: e.message }));
    return true;
  }
  if (message?.type === "save-page") {
    savePage(message.tab).then((made) => sendResponse({ saved: !!made }), (e) => sendResponse({ error: e.message, signIn: e.signIn }));
    return true;
  }
  if (message?.type === "reschedule") {
    scheduleSync().then(() => sendResponse({ ok: true }));
    return true;
  }
  return false;
});

async function captureFromTab(tab, { selectionText, linkUrl, srcUrl } = {}) {
  try {
    const made = await (selectionText?.trim() ? saveSelection(tab, selectionText.trim())
      : linkUrl ? saveLink(tab, linkUrl)
      : srcUrl ? savePicture(tab, srcUrl)
      : savePage(tab));
    // Grey when the capture waits for the server.
    await AquamarineApi.badge("+1", made ? "#1b6e45" : "#5d6067", "Aquamarine");
    setTimeout(() => sync(), 1500);
  } catch (e) {
    await AquamarineApi.showFailure(e);
  }
}

// Lets the extension read the tab that the member saves. Called before
// anything else is waited for, as a browser asks only straight after a click.
const askForScripting = () => ext.permissions.request({ permissions: [ "scripting" ] }).catch(() => false);

const taskFor = (title, ...notes) => ({ title: title.slice(0, 300), notes: notes.filter(Boolean).join("\n") });
const titleOf = (tab) => (tab?.title || "Untitled").trim();

async function savePage(tab) {
  const page = await readTab(tab.id) ?? { url: tab.url, title: tab.title };
  return orSignIn(AquamarineApi.savePage(page, taskFor(page.title?.trim() || page.url, page.url)));
}
const saveLink = (tab, url) => orSignIn(AquamarineApi.savePage({ url }, taskFor((tab?.title || url).trim(), url)));

function saveSelection(tab, words) {
  const from = pageLink(tab);
  const lines = words.split(/\s*\n\s*/).map(shownAsWritten).join("\n").slice(0, ENTRY_CHARS - from.length).replace(/\\+$/, "");
  return orSignIn(AquamarineApi.addEntry([ from, lines ].filter(Boolean).join("\n"), taskFor(words, titleOf(tab), tab?.url)));
}
async function savePicture(tab, address) {
  if (!/^https?:/.test(address) || address.length > 2000) throw new Error("This picture has no address to keep.");
  return orSignIn(AquamarineApi.addEntry([ pageLink(tab), `![](${linkTarget(address)})` ].filter(Boolean).join("\n"), taskFor(titleOf(tab), address)));
}

// A sign-in from before pages went to Saved.
const orSignIn = (saving) => saving.catch((e) => {
  throw e.status === 403 ? Object.assign(new Error("This sign-in can't save pages."), { signIn: true }) : e;
});

// The server takes 20,000 characters.
const ENTRY_CHARS = 19000;
// The words of a page add no links, tags or formatting to the note. The
// workspace reads tags, highlights and comments before Markdown's escapes, so
// those are written as entities (web_read/markdown.rs `escaped`).
const ENTITIES = { "#": "&#35;", "=": "&#61;", "%": "&#37;", "&": "&amp;" };
const withEntities = (text) => text.replace(/&(?=#?\w+;)|#(?=[\p{L}\p{N}_/-]*[\p{L}_])|=(?==)|%(?=%)/gu, (c) => ENTITIES[c]);
const asLabel = (text) => withEntities(text).replace(/[\\`*_[\]<>|~!]/g, "\\$&");
const shownAsWritten = (line) => withEntities(line)
  .replace(/[\\`*[\]]|~(?=~)|<(?=[a-z/!])|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/giu, "\\$&")
  .replace(/^(?=#{1,6}(\s|$)|>|\||[-+](\s|$)|-[-\s]*$|~)/, "\\")
  .replace(/^(\d{1,9})(?=[.)](\s|$))/, "$1\\");
// As the server writes one (web_read/markdown.rs `link_address`).
const linkTarget = (url) => url.replace(/[()<>\s|\\[]|%(?=%)/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);
const pageLink = (tab) => (/^https?:/.test(tab?.url ?? "") ? `[${asLabel(titleOf(tab).replace(/\s+/g, " ").slice(0, 120))}](${linkTarget(tab.url)})` : "");

// What the server reads of a page (web_fetch.rs MAX_BYTES).
const PAGE_BYTES = 1_000_000;
// The page as the member sees it. Null without the permission, and where the
// browser lets no extension read.
async function readTab(tabId) {
  try {
    const [ { result } ] = await ext.scripting.executeScript({ target: { tabId }, func: readPage });
    if (!result) return null;
    const bytes = new TextEncoder().encode(result.html);
    return { ...result, html: new TextDecoder().decode(bytes.subarray(0, PAGE_BYTES)) };
  } catch {
    return null;
  }
}
// Runs in the page. Leaves out what is no text of the page, so that a long
// one fits, what the page hides, and fields, which hold what the member typed.
function readPage() {
  if (!/html/.test(document.contentType)) return null;
  const page = document.implementation.createHTMLDocument("").importNode(document.documentElement, true);
  const copies = page.querySelectorAll("body *");
  const hidden = [];
  for (const [ i, element ] of document.documentElement.querySelectorAll("body *").entries()) {
    const { display, visibility } = getComputedStyle(element);
    if (display === "none" && element.localName !== "script") hidden.push(copies[i]);
    else if (visibility !== "visible") hidden.push(...[ ...copies[i].childNodes ].filter((node) => node.nodeType === Node.TEXT_NODE));
  }
  for (const node of hidden) node.remove();
  for (const element of page.querySelectorAll("script:not([type='application/ld+json' i]), style, noscript, template, svg, img, picture, video, audio, canvas, iframe, object, input, textarea, select, [contenteditable]:not([contenteditable='false' i]), [role='textbox' i]")) element.remove();
  return { url: location.href, title: document.title, html: page.outerHTML };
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
