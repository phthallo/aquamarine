// The Task tab: runs one task at a time in this browser. It holds the
// connection to the server, asks the member, and carries out each action in
// the task's tabs through page.js.
const { siteOf, decide } = AquamarineRules;
const $ = (id) => document.getElementById(id);
// The task, and the key of a sealed one until it is kept in its record.
const [ id, given = "" ] = location.hash.slice(1).split(".");

const LOAD_MS = 30000;
const DEFAULTS = { sites: "ask", send: "ask", commit: "ask", sign_in: "ask", delete: "ask", pay: "never" };
const CHOICES = [
  [ "send", "Send forms and messages", [ [ "ask", "Ask" ], [ "allow", "Allow" ] ] ],
  [ "commit", "Add to basket, accept terms", [ [ "ask", "Ask" ], [ "allow", "Allow" ] ] ],
  [ "sign_in", "Sign in with saved logins", [ [ "ask", "Ask" ], [ "allow", "Allow" ] ] ],
  [ "delete", "Delete", [ [ "ask", "Ask" ], [ "allow", "Allow" ] ] ],
  [ "pay", "Pay", [ [ "never", "Never" ], [ "ask", "Ask" ] ] ]
];
const QUESTIONS = { send: "Send on", commit: "Add or accept on", sign_in: "Sign in to", delete: "Delete on", pay: "Pay on", share: "Give access on", unknown: "Click on" };
const PROBLEMS = {
  paused: "Paused", stopped: "Stopped", interrupted: "Interrupted", refused: "Refused", site_refused: "Site not allowed", site_skipped: "Site skipped",
  never_allowed: "Not allowed", not_supported: "Not supported", for_member: "Needs you", tab_closed: "Tab closed", load_failed: "Didn't load", load_timeout: "Took too long",
  element_changed: "Page changed", stale_read: "Page changed", element_covered: "Covered", total_changed: "Total changed", total_not_found: "No clear total", payment_not_saved: "Wants card details", sign_in_failed: "Sign-in failed"
};
const ENDINGS = { finished: "Finished", stopped: "Stopped", step_limit: "Stopped at the step limit", time_limit: "Stopped at the time limit", paused_too_long: "Ended after 24 hours paused", failed: "Failed", ended: "Ended", signed_out: "Signed out" };

let schema;
let task;
let link;
let record;
let remembered = {};
let groupsWork = false;
let releaseLock = () => {};
let server = "";

let halted = "paused";
let halting = deferred();
let over = false;
let online = true;
let membersTurn = false;
let asking = Promise.resolve();
let reads = 0;
let tabCount = 0;
let group;
const tabs = new Map();
const results = new Map();
const loads = new Map();
const opened = [];

function deferred() {
  const made = {};
  made.promise = new Promise((resolve, reject) => Object.assign(made, { resolve, reject }));
  return made;
}
const failure = (code) => Object.assign(new Error(code), { code });
const make = (name, props = {}, ...children) => {
  const el = Object.assign(document.createElement(name), props);
  el.append(...children);
  return el;
};
// The second click of a double click could answer the next question.
const button = (text, act, primary = false) => make("button", { type: "button", className: primary ? "btn btn-primary" : "btn", textContent: text, onclick: (event) => { if (event.detail < 2) act(); } });

// Checks a value against the parts of JSON Schema that actions.json uses.
function fits(value, rule) {
  if (rule.$ref) return fits(value, schema.$defs[rule.$ref.split("/").pop()]);
  if ("const" in rule) return value === rule.const;
  if (rule.enum) return rule.enum.includes(value);
  switch (rule.type) {
    case "string":
      return typeof value === "string" && value.length >= (rule.minLength ?? 0) && value.length <= (rule.maxLength ?? Infinity) && (!rule.pattern || new RegExp(rule.pattern).test(value));
    case "integer":
      return Number.isInteger(value) && value >= (rule.minimum ?? -Infinity) && value <= (rule.maximum ?? Infinity);
    case "boolean":
      return typeof value === "boolean";
    case "array":
      return Array.isArray(value) && value.length <= (rule.maxItems ?? Infinity) && value.every((item) => fits(item, rule.items));
    case "object": {
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const properties = rule.properties ?? {};
      return (rule.required ?? []).every((name) => Object.hasOwn(value, name))
        && Object.entries(value).every(([ name, inner ]) => Object.hasOwn(properties, name) ? fits(inner, properties[name]) : rule.additionalProperties !== false);
    }
    default:
      return false;
  }
}

// What outlives this page: the key that lets it go on, the choices, and the
// site access to give back at the end.
const saveRecord = () => AquamarineTasks.saveRecord(id, record);
function saveTabs() {
  return ext.storage.session.set({ [`tabs-${id}`]: { group, tabs: [ ...tabs.values() ].filter((tab) => !tab.closed).map(({ name, tabId, site }) => ({ name, tabId, site })) } });
}

// Sites

const patterns = (address) => AquamarineTasks.patterns(address);
const hasAccess = (addresses) => ext.permissions.contains({ permissions: [ "scripting" ], origins: addresses.map((address) => `${new URL(address).protocol}//${new URL(address).hostname}/*`) }).catch(() => false);
const EVERYWHERE = [ "https://*/*", "http://*/*" ];

// Addresses inside the member's own network are never part of "any site".
function isPrivate(host) {
  return host.startsWith("[") || !host.includes(".") || /\.(local|localhost|internal|lan|home|arpa|test)$/.test(host) || /^(0|10|127|169\.254|192\.168|172\.(1[6-9]|2\d|3[01])|100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7]))\./.test(host);
}
function isAllowed(address) {
  const site = siteOf(address);
  if (!site || isOwnServer(address) || record.skipped.includes(site)) return false;
  return record.sites.includes(site) || (record.permissions.sites === "any" && !isPrivate(site));
}
// The task must never act as the member in Aquamarine itself.
function isOwnServer(address) {
  return new URL(address).host.replace(/^www\./, "") === new URL(server).host.replace(/^www\./, "");
}

// Called straight from a click, because the browser only asks then.
function requestAccess(origins) {
  record.asked = [ ...new Set([ ...record.asked, ...origins ]) ];
  return ext.permissions.request({ permissions: [ "scripting", ...(groupsWork ? [ "tabGroups" ] : []) ], origins });
}

async function allowSite(address, step) {
  const site = siteOf(address);
  if (!site || isOwnServer(address)) throw failure("site_refused");
  if (record.skipped.includes(site)) throw failure("site_skipped");
  if (isAllowed(address) && await hasAccess([ address ])) return;
  const answer = await approval("site", step, { site, title: `Open ${site}?`, allow: () => requestAccess(patterns(address)), refuse: "Skip site" });
  if (answer.allowed) {
    record.sites = [ ...new Set([ ...record.sites, site ]) ];
    await saveRecord();
    link.send("permissions", { sites: record.sites, permissions: record.permissions });
    if (!task.sites.some((known) => siteOf(known.url) === site)) task.sites.push({ url: address });
    showSites();
    return;
  }
  await skip(site);
  throw failure("site_refused");
}

async function skip(site) {
  if (over || !site || record.skipped.includes(site)) return;
  record.skipped.push(site);
  link.send("site_skipped", { site });
  await saveRecord();
}

// Questions. They are asked one at a time, and pausing or stopping withdraws them.

function ask(title, build) {
  const turn = asking.then(async () => {
    if (halted) throw failure(halted);
    const answered = deferred();
    $("question-title").textContent = title;
    $("question-body").replaceChildren(...build(answered.resolve));
    $("question").hidden = false;
    $("question-title").focus();
    $("announce").textContent = title;
    document.title = `Needs you: ${task.title}`;
    try {
      return await Promise.race([ answered.promise, halting.promise ]);
    } finally {
      $("question").hidden = true;
      $("question-body").replaceChildren();
      document.title = task.title;
    }
  });
  asking = turn.catch(() => {});
  return turn;
}

async function approval(kind, step, { site, title, label = "", total, details = [], allow, refuse = "Refuse" }) {
  const approvalId = crypto.randomUUID();
  link.send("approval_asked", { approval: approvalId, action: step.action.id, kind, site, ...(label ? { label } : {}), ...(total ? { total: total.slice(0, 40) } : {}) });
  step.show("waiting");
  const keep = [ "send", "commit", "sign_in", "delete" ].includes(kind) ? make("input", { type: "checkbox" }) : null;
  const allowed = await ask(title, (answer) => [
    ...details,
    ...(keep ? [ make("label", { className: "check" }, keep, "Remember for this site") ] : []),
    make("div", { className: "actions" },
      button("Allow", async () => {
        const granted = allow ? await allow().catch(() => false) : true;
        if (granted) answer(true);
      }, true),
      button(refuse, () => answer(false)))
  ]);
  const remember = Boolean(allowed && keep?.checked);
  if (remember) {
    remembered = (await ext.storage.local.get([ "browserSites" ])).browserSites ?? {};
    remembered[site] = { ...remembered[site], [kind]: "allow" };
    await ext.storage.local.set({ browserSites: remembered });
  }
  link.send("approval_answered", { approval: approvalId, answer: allowed ? "allowed" : "refused", remembered: remember });
  step.show("working");
  return { allowed };
}

async function permit(kind, step, site, { label, total, details }) {
  step.kind = kind;
  const verdict = decide(kind, record.permissions, remembered[site]);
  if (verdict === "run") return;
  if (verdict !== "ask") throw failure(verdict);
  // The app asks in the same words (askText in clients/app/src/browser_task.ts).
  const title = kind === "commit" && label ? `Press “${AquamarineLogins.scrub(label)}” on ${site}?` : `${QUESTIONS[kind]} ${site}?`;
  const { allowed } = await approval(kind, step, { site, label, total, details, title });
  if (!allowed) throw failure("refused");
}

const facts = (...pairs) => make("dl", {}, ...pairs.flatMap(([ name, value ]) => [ make("dt", { textContent: AquamarineLogins.scrub(name) }), make("dd", { textContent: AquamarineLogins.scrub(value) }) ]));

// Tabs

ext.tabs.onUpdated.addListener((tabId, change) => {
  if (change.status === "loading" || change.url) loads.set(tabId, (loads.get(tabId) ?? 0) + 1);
});
ext.tabs.onCreated.addListener((tab) => { if (tab.openerTabId) opened.push({ tabId: tab.id, from: tab.openerTabId }); });
ext.tabs.onRemoved.addListener((tabId) => {
  const tab = [ ...tabs.values() ].find((known) => known.tabId === tabId);
  if (!tab || tab.closed) return;
  tab.closed = true;
  if (over) return;
  saveTabs();
  if (!tab.closing) skip(tab.site);
});

function tabNamed(name) {
  const tab = tabs.get(name) ?? (() => { throw failure("no_such_tab"); })();
  if (tab.closed) throw failure("tab_closed");
  return tab;
}
const openTabs = () => [ ...tabs.values() ].filter((tab) => !tab.closed);

// Stops waiting when the task is paused or stopped.
const unlessHalted = (promise) => Promise.race([ promise, halting.promise ]);

function info(tab) {
  return ext.tabs.get(tab.tabId).catch(() => { throw failure("tab_closed"); });
}

async function loaded(tab) {
  const finished = deferred();
  let later;
  const check = async (tabId, final) => {
    if (tabId !== tab.tabId) return;
    const now = await ext.tabs.get(tab.tabId).catch(() => null);
    if (now && now.status !== "complete") return;
    // Without an address it is a site without access, or the empty page that
    // Firefox shows for a moment before the first load.
    if (!now || final === true || (now.url && now.url !== "about:blank")) finished.resolve(true);
    else later ??= setTimeout(() => { later = undefined; check(tabId, true); }, 2000);
  };
  ext.tabs.onUpdated.addListener(check);
  ext.tabs.onRemoved.addListener(check);
  const timer = setTimeout(() => finished.resolve(false), LOAD_MS);
  try {
    check(tab.tabId);
    return await unlessHalted(finished.promise);
  } finally {
    clearTimeout(timer);
    clearTimeout(later);
    ext.tabs.onUpdated.removeListener(check);
    ext.tabs.onRemoved.removeListener(check);
  }
}

// Whether the tab began to load or changed its address since `before`.
async function moved(tab, before) {
  if ((loads.get(tab.tabId) ?? 0) !== before) return true;
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return (loads.get(tab.tabId) ?? 0) !== before;
}

async function addTab(tabId, site) {
  const tab = { name: `t${tabCount += 1}`, tabId, site, approved: new Set(), failedSignIns: new Set() };
  tabs.set(tab.name, tab);
  try {
    group = await ext.tabs.group({ tabIds: [ tabId ], ...(group === undefined ? {} : { groupId: group }) });
    await ext.tabGroups?.update(group, { title: task.title });
  } catch {
    // This browser has no tab groups, or the member closed the group.
    group = undefined;
  }
  await saveTabs();
  return tab;
}

function discard(tab) {
  tab.closing = true;
  return ext.tabs.remove(tab.tabId).catch(() => {});
}

async function openAddress(address, step, tab) {
  let url;
  try { url = new URL(address); } catch { throw failure("bad_address"); }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password) throw failure("bad_address");
  await allowSite(url.href, step);
  const isNew = !tab;
  if (tab) {
    const before = loads.get(tab.tabId) ?? 0;
    await ext.tabs.update(tab.tabId, { url: url.href });
    await moved(tab, before);
  } else {
    if (openTabs().length >= schema.limits.open_tabs) throw failure("too_many_tabs");
    const made = await ext.tabs.create({ url: url.href, active: false });
    tab = await addTab(made.id, siteOf(url.href));
  }
  try {
    if (!await loaded(tab)) throw failure("load_timeout");
    const page = await pageOf(tab);
    // An error page of the browser keeps the address, and refuses scripts.
    await ext.scripting.executeScript({ target: { tabId: tab.tabId }, func: () => true }).catch(() => { throw failure("load_failed"); });
    return page;
  } catch (e) {
    if (isNew && !halted) await discard(tab);
    throw e;
  }
}

// Where a tab is, once its site is known to be allowed. The browser hides the
// address of a site that the extension has no access to.
async function pageOf(tab) {
  const { url, title = "" } = await info(tab);
  if (!url || !isAllowed(url)) throw failure("site_refused");
  tab.site = siteOf(url);
  return { tab: tab.name, url, title: title.slice(0, 300) };
}

function connectPage(tab, note) {
  const ready = deferred();
  const port = ext.tabs.connect(tab.tabId, { name: "aquamarine-task", frameId: 0 });
  const left = deferred();
  tab.port = port;
  tab.left = left;
  // A new page counts its forms from the start again.
  tab.approved.clear();
  port.onMessage.addListener((message) => {
    if (over) return;
    if (message.type === "ready") ready.resolve();
    else if (message.type === "acting") tab.acting = true;
    else if (message.type === "pause") pause("member");
    else if (message.type === "stop") stop();
    else if (message.type === "member" && !membersTurn) pause("member_used_tab");
  });
  port.onDisconnect.addListener(() => {
    // Reading it stops Chrome from logging that the page went away.
    void ext.runtime.lastError;
    ready.resolve();
    left.resolve();
    if (tab.port === port) tab.port = undefined;
  });
  tell(tab, note);
  return ready.promise;
}

async function enter(tab, step) {
  if (!await loaded(tab)) throw failure("load_timeout");
  const { url } = await info(tab);
  if (!url) throw failure("site_refused");
  if (!/^https?:/.test(url)) throw failure("page_unreadable");
  await allowSite(url, step);
  tab.site = siteOf(url);
  const target = { tabId: tab.tabId };
  try {
    const [ found ] = await ext.scripting.executeScript({ target, func: () => Boolean(globalThis.AquamarinePage) });
    if (!found?.result) await ext.scripting.executeScript({ target, files: [ "vendor/page-controller.js", "rules.js", "page.js" ] });
    if (!found?.result || !tab.port) await connectPage(tab, step.note);
    else tell(tab, step.note);
  } catch {
    throw failure("page_unreadable");
  }
  const [ active ] = await ext.tabs.query({ active: true, currentWindow: true });
  if (active && active.id !== tab.tabId && openTabs().some((known) => known.tabId === active.id)) await ext.tabs.update(tab.tabId, { active: true });
}

function tell(tab, note) {
  tab.note = note ?? tab.note ?? "";
  try { tab.port?.postMessage({ type: "state", halted, note: tab.note }); } catch { tab.port = undefined; }
}

// Runs one command of page.js. Answers undefined when the page went away.
function inPage(tab, command, args) {
  const answer = ext.scripting.executeScript({
    target: { tabId: tab.tabId },
    func: (site, name, values) => globalThis.AquamarinePage?.run(site, name, values) ?? { error: "stale_read" },
    args: [ tab.site, command, args ]
  }).then(([ found ]) => found?.result ?? undefined).catch(() => undefined);
  // Chrome may never answer for a page that was left during the call.
  const left = tab.left.promise.then(() => new Promise((resolve) => setTimeout(resolve, 500)));
  return Promise.race([ answer, left ]);
}

async function call(tab, step, command, args = {}) {
  await enter(tab, step);
  const answer = await unlessHalted(inPage(tab, command, args));
  if (!answer) throw failure("stale_read");
  if (answer.error) throw failure(answer.error);
  return answer.value;
}

// Actions

async function control(step, action, args, extra = {}) {
  const tab = tabNamed(args.tab);
  if (args.read !== tab.read) throw failure("stale_read");
  const at = { read: args.read, element: args.element, action };
  const found = await call(tab, step, "inspect", at);
  step.name(found.label, extra);
  if (found.problem) {
    step.kind = "pay";
    throw failure(record.permissions.pay === "never" ? "never_allowed" : found.problem);
  }
  if (/^https?:/.test(found.goes)) await allowSite(found.goes, step);

  // Filling in a form is allowed once for that form, until the page is left.
  const form = `${action === "click" ? "" : found.kind}:${found.group}`;
  if (action === "click" || found.kind === "look" || !tab.approved.has(form)) {
    // The title of a commit names its button already.
    const details = found.kind === "commit" && found.label ? [] : [ found.kind === "pay"
      ? facts([ "Seller", tab.site ], [ "Total", found.total ])
      : facts([ action === "click" ? "Button" : found.label || "Field", action === "click" ? found.label || "No name" : extra.text ?? extra.option ]) ];
    await permit(found.kind, step, tab.site, { label: found.label, total: found.total, details });
    if (action !== "click") tab.approved.add(form);
  } else {
    step.kind = found.kind;
  }
  if (action === "click" && found.newTab) return { tab, opens: found.goes };

  const before = loads.get(tab.tabId) ?? 0;
  tab.acting = false;
  opened.length = 0;
  // Not cut short by Pause: the page stops by itself before it sends any event,
  // and an answer after that says that the action happened.
  const answer = await inPage(tab, "act", { ...at, ...extra, kind: found.kind, total: found.total });
  if (answer?.error) throw failure(answer.error);
  if (!answer && !tab.acting) throw failure(halted || "stale_read");
  return { tab, value: answer?.value, moved: !answer || (found.goes ? await moved(tab, before) : (loads.get(tab.tabId) ?? 0) !== before) };
}

async function click(step, args) {
  const done = await control(step, "click", args);
  if (done.opens) return { ...await openAddress(done.opens, step), navigated: true, changed: true };
  const popup = opened.find((made) => made.from === done.tab.tabId);
  if (popup) {
    const tab = await addTab(popup.tabId, "");
    if (openTabs().length > schema.limits.open_tabs) {
      await discard(tab);
      throw failure("too_many_tabs");
    }
    try {
      if (!await loaded(tab)) throw failure("load_timeout");
      return { ...await pageOf(tab), navigated: true, changed: true };
    } catch (e) {
      // The server never hears of this tab, so it must not count as one of the task's.
      tabs.delete(tab.name);
      throw e;
    }
  }
  if (done.moved && !await loaded(done.tab)) throw failure("load_timeout");
  return { ...await pageOf(done.tab), navigated: done.moved, changed: done.moved || done.value.changed };
}

async function signIn(step, { tab: name }) {
  const tab = tabNamed(name);
  const state = await call(tab, step, "signInState");
  const { origin } = new URL((await info(tab)).url);
  step.kind = "sign_in";
  const usable = !state.problem && origin.startsWith("https:") && !tab.failedSignIns.has(origin);

  if (usable) {
    let login = null;
    if (state.filled) {
      await permit("sign_in", step, tab.site, { details: [ facts([ "Login", "Filled in by the browser" ]) ] });
    } else {
      login = await AquamarineLogins.get(origin);
      if (login) await permit("sign_in", step, tab.site, { details: [ facts([ "Login", login.username ]) ] });
      else login = await askForLogin(tab, step, origin);
    }
    if (state.filled || login) {
      const before = loads.get(tab.tabId) ?? 0;
      tab.acting = false;
      const answer = await inPage(tab, "signIn", { origin, filled: state.filled, username: login?.username, password: login?.password });
      if (answer?.error && [ "paused", "stopped" ].includes(answer.error)) throw failure(answer.error);
      if (!answer || (loads.get(tab.tabId) ?? 0) !== before) await loaded(tab);
      if (!answer?.error && !(await call(tab, step, "signInState")).password) return { ...await pageOf(tab), by: "saved_login" };
      // One try only: more could lock the member's account.
      tab.failedSignIns.add(origin);
    }
  }
  await memberInTab(tab, step, `Sign in to ${tab.site}`);
  if ((await call(tab, step, "signInState")).password) throw failure("sign_in_failed");
  return { ...await pageOf(tab), by: "member" };
}

// Answers the login to use, or null when the member signs in by themselves.
async function askForLogin(tab, step, origin) {
  step.show("waiting");
  const answer = await ask(`${tab.site} wants a sign-in`, (done) => [ make("div", { className: "actions" },
    button("Use a login", () => done("login"), true),
    button("Open the tab", () => done("tab")),
    button("Skip this site", () => done("skip"))) ]);
  if (answer === "skip") {
    await skip(tab.site);
    throw failure("site_skipped");
  }
  if (answer === "tab") return null;
  const login = await ask(`Login for ${tab.site}`, (done) => {
    const username = make("input", { autocomplete: "off", spellcheck: false });
    const password = make("input", { type: "password", autocomplete: "off", required: true });
    const form = make("form", {},
      make("label", { className: "field" }, "Username", username),
      make("label", { className: "field" }, "Password", password),
      make("div", { className: "actions" }, make("button", { className: "btn btn-primary", textContent: "Save and sign in" }), button("Cancel", () => done(null))));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      done({ username: username.value, password: password.value });
    });
    return [ form ];
  });
  if (!login) return null;
  await AquamarineLogins.save(origin, login.username, login.password);
  step.show("working");
  return login;
}

// The member does something in a tab: a sign-in, a bot check or a code.
async function memberInTab(tab, step, title) {
  step.show("waiting");
  membersTurn = true;
  try {
    const answer = await ask(title, (done) => [ make("div", { className: "actions" },
      button("Open the tab", () => ext.tabs.update(tab.tabId, { active: true }), true),
      button("Done", () => done("done")),
      button("Skip this site", () => done("skip"))) ]);
    if (answer === "skip") {
      await skip(tab.site);
      throw failure("site_skipped");
    }
  } finally {
    membersTurn = false;
  }
  step.show("working");
}

async function askMember(step, { about, question, choices, tab: name }) {
  if (about !== "question") {
    if (!name) throw failure("bad_arguments");
    await memberInTab(tabNamed(name), step, question);
    return { answer: "done" };
  }
  step.show("waiting");
  const answer = await ask(question, (done) => {
    const no = button("Don't answer", () => done(null));
    if (choices?.length) return [ make("div", { className: "actions" }, ...choices.map((choice) => button(choice, () => done(choice))), no) ];
    const text = make("input", { maxLength: 1000, required: true, ariaLabel: question });
    const form = make("form", {}, text, make("div", { className: "actions" }, make("button", { className: "btn btn-primary", textContent: "Answer" }), no));
    form.addEventListener("submit", (event) => {
      event.preventDefault();
      done(text.value);
    });
    return [ form ];
  });
  if (answer === null) throw failure("refused");
  return { answer };
}

const newRead = (tab) => { tab.read = `r${reads += 1}`; return tab.read; };

const actions = {
  async open(step, { url, tab }) {
    const kind = AquamarineRules.classifyAddress(url);
    // An address shows no total to approve.
    if (kind === "pay") {
      step.kind = kind;
      throw failure(record.permissions.pay === "never" ? "never_allowed" : "total_not_found");
    }
    if (kind !== "look") {
      await allowSite(url, step);
      await permit(kind, step, siteOf(url), { details: [ facts([ "Address", url ]) ] });
    }
    return openAddress(url, step, tab && tabNamed(tab));
  },
  async read(step, args) {
    const tab = tabNamed(args.tab);
    if (args.continue && args.continue !== tab.read) throw failure("stale_read");
    const value = await (args.continue ? call(tab, step, "more", { read: args.continue }) : call(tab, step, "read", { id: newRead(tab), scope: args.scope ?? "visible" }));
    return { tab: tab.name, ...value };
  },
  async find(step, args) {
    const tab = tabNamed(args.tab);
    return { tab: tab.name, ...await call(tab, step, "find", { id: newRead(tab), text: args.text }) };
  },
  click,
  async fill(step, args) {
    const { tab, value } = await control(step, "fill", args, { text: args.text });
    return { tab: tab.name, filled: value?.filled ?? false };
  },
  async choose(step, args) {
    const { tab, value } = await control(step, "choose", args, { option: args.option });
    // A page that moved on took the choice.
    return { tab: tab.name, chosen: value?.chosen ?? true };
  },
  async scroll(step, { tab: name, ...args }) {
    const tab = tabNamed(name);
    if (args.element !== undefined && args.read !== tab.read) throw failure("stale_read");
    return { tab: name, ...await call(tab, step, "scroll", args) };
  },
  async wait(step, { tab: name, ...args }) {
    return { tab: name, ...await call(tabNamed(name), step, "wait", args) };
  },
  async back(step, { tab: name }) {
    const tab = tabNamed(name);
    const before = loads.get(tab.tabId) ?? 0;
    await ext.tabs.goBack(tab.tabId).catch(() => { throw failure("no_earlier_page"); });
    if (!await moved(tab, before)) throw failure("no_earlier_page");
    if (!await loaded(tab)) throw failure("load_timeout");
    return pageOf(tab);
  },
  async switch_tab(step, { tab: name }) {
    const tab = tabNamed(name);
    await enter(tab, step);
    return pageOf(tab);
  },
  async close_tab(_step, { tab: name }) {
    await discard(tabNamed(name));
    tabs.get(name).closed = true;
    await saveTabs();
    return { open_tabs: openTabs().map((tab) => tab.name) };
  },
  sign_in: signIn,
  ask_member: askMember,
  async finish() { return {}; }
};

async function begin(action) {
  if (results.has(action.id)) {
    const first = results.get(action.id);
    if (first) link.send("result", first);
    return;
  }
  if (record.begun.includes(action.id)) {
    link.send("result", { action: action.id, ok: false, error: "interrupted" });
    return;
  }
  results.set(action.id, null);
  record.begun = [ ...record.begun, action.id ].slice(-200);
  await saveRecord();
  const step = addStep(action);
  let result;
  try {
    if (halted) throw failure(halted);
    if (!Object.hasOwn(schema.actions, action.name)) throw failure("unknown_action");
    if (!fits(action.arguments, schema.actions[action.name].arguments)) throw failure("bad_arguments");
    result = { ok: true, value: await actions[action.name](step, action.arguments) };
    step.show("done");
  } catch (e) {
    const error = Object.hasOwn(schema.errors, e.code ?? "") ? e.code : "failed";
    result = { ok: false, error };
    step.show("failed", PROBLEMS[error] ?? "Failed");
  }
  result = { action: action.id, ...result, ...(step.kind ? { kind: step.kind } : {}) };
  results.set(action.id, result);
  // Answers can hold a whole page, so only recent ones are kept to send again.
  if (results.size > 20) results.delete(results.keys().next().value);
  if (!over) link.send("result", result);
}

// The list of steps

function addStep(action) {
  const args = action.arguments;
  const names = {
    open: `Open ${siteOf(args.url) || "a page"}`, read: "Read the page", find: "Search the page", click: "Click", fill: "Fill in", choose: "Choose", scroll: "Scroll", wait: "Wait",
    back: "Go back", switch_tab: "Switch tab", close_tab: "Close tab", sign_in: "Sign in", ask_member: "Question", finish: "Finish"
  };
  const name = make("span", { className: "name", textContent: action.note || (names[action.name] ?? "Unknown step") });
  const site = make("span", { className: "site" });
  const result = make("span", { className: "result" });
  const row = make("li", {}, make("span", { className: "mark" }), name, site, result);
  $("steps").append(row);
  const step = {
    action,
    note: name.textContent,
    name(label) {
      if (!action.note && label) name.textContent = `${names[action.name]} “${AquamarineLogins.scrub(label)}”`;
    },
    show(state, text = { working: "Working", waiting: "Waiting for you", done: "Done" }[state]) {
      row.dataset.state = state;
      result.textContent = text;
      const { site: now } = tabs.get(args.tab) ?? {};
      site.textContent = action.name === "open" ? siteOf(args.url) : now ?? "";
      if (state !== "done") $("announce").textContent = `${name.textContent}: ${text}`;
    }
  };
  step.show("working");
  row.scrollIntoView({ block: "nearest" });
  return step;
}

// Pause, resume, stop and the end

function setHalted(state) {
  if (state) {
    halted = state;
    halting.reject(failure(state));
  } else {
    halted = "";
    halting = deferred();
    halting.promise.catch(() => {});
  }
  for (const tab of openTabs()) tell(tab);
  render();
}

function pause(reason) {
  if (halted || over) return;
  setHalted("paused");
  if (reason) link.send("pause", { reason });
}

function stop() {
  if (over) return;
  link ??= connect();
  link.send("stop");
  end("stopped");
}

async function end(reason) {
  if (over) return;
  over = true;
  link?.close();
  setHalted("stopped");
  for (const tab of tabs.values()) tab.port?.disconnect();
  $("setup").hidden = true;
  $("state").textContent = ENDINGS[reason] ?? "Ended";
  // After signing in again the task can go on.
  if (reason !== "signed_out") {
    await AquamarineTasks.forget(id);
    await ext.storage.session.remove(`tabs-${id}`);
  }
  releaseLock();
}

function render() {
  const running = !over && Boolean(link);
  $("pause").hidden = !running || Boolean(halted);
  $("resume").hidden = !running || halted !== "paused";
  $("stop").hidden = !running;
  $("steps-section").hidden = !running && !$("steps").children.length;
  $("setup-actions").hidden = Boolean(link);
  if (!over) $("state").textContent = !running ? "" : !online ? "Reconnecting" : halted === "paused" ? "Paused" : "Running";
}

const handlers = {
  event(name, data, last) {
    if (over || !Object.hasOwn(schema.events, name) || !schema.events[name].data || !fits(data, schema.events[name].data)) return;
    record.last = last;
    if (name === "action") begin(data);
    else if (name === "site") {
      if (!task.sites.some((site) => siteOf(site.url) === siteOf(data.url)) && task.sites.length < 60) {
        task.sites.push({ ...data, ticked: false });
        showSites();
      }
    } else if (name === "pause") pause();
    else if (name === "end") end(data.reason);
  },
  online(now) {
    online = now;
    render();
  },
  over: end
};

// Choosing sites and permissions

function showSites() {
  $("sites").replaceChildren(...task.sites.filter((site) => siteOf(site.url)).map((site) => {
    const host = siteOf(site.url);
    const allowed = record.sites.includes(host);
    const box = make("input", { type: "checkbox", checked: allowed || (!link && site.ticked !== false), disabled: Boolean(link) });
    box.dataset.url = site.url;
    box.addEventListener("change", countSites);
    return make("li", {}, make("label", {}, box, make("span", { className: "name", textContent: host }), make("span", { className: "note", textContent: site.note ?? "" })));
  }));
  countSites();
}

const chosenSites = () => [ ...$("sites").querySelectorAll("input:checked") ].map((box) => box.dataset.url);
function countSites() {
  const count = chosenSites().length;
  $("allow").textContent = count === 0 ? "Start" : count === 1 ? "Allow 1 site" : `Allow ${count} sites`;
}

function showPermissions() {
  for (const [ name, title, options ] of CHOICES) {
    $("permissions").append(make("div", { className: "choice", role: "radiogroup", ariaLabel: title }, title, make("div", { className: "options" }, ...options.map(([ value, text ]) => {
      const input = make("input", { type: "radio", name, value, checked: record.permissions[name] === value });
      input.addEventListener("change", async () => {
        record.permissions = { ...record.permissions, [name]: value };
        await saveRecord();
        if (link && !over) link.send("permissions", { sites: record.sites, permissions: record.permissions });
      });
      return make("label", {}, input, make("span", { textContent: text }));
    }))));
  }
}

async function allow(origins, addresses, any) {
  if (!await requestAccess(origins).catch(() => false)) {
    $("state").textContent = "Not allowed by the browser";
    return;
  }
  record.sites = [ ...new Set([ ...record.sites, ...addresses.map(siteOf) ]) ];
  record.permissions = { ...record.permissions, sites: any ? "any" : "ask" };
  await saveRecord();
  start();
}

const connect = () => AquamarineTasks.connect(id, record.key, record.last, handlers, record.secret);
function start() {
  link = connect();
  setHalted("");
  link.send("ready", { sites: record.sites, permissions: record.permissions });
  showSites();
}

// Starting

async function lockThisBrowser() {
  const hold = (options) => new Promise((resolve) => {
    navigator.locks.request("aquamarine-task", options, (lock) => {
      resolve(Boolean(lock));
      return lock ? new Promise((release) => { releaseLock = release; }) : undefined;
    });
  });
  if (await hold({ ifAvailable: true })) return;
  $("state").textContent = "Waiting for another task";
  await hold({});
  $("state").textContent = "";
}

// The workspace is saved last, once the new sign-in works.
function askForSignIn() {
  $("state").after(button("Sign in again", () => AquamarineApi.signInAgain(), true));
  ext.storage.onChanged.addListener((changes) => { if (changes.account?.newValue) location.reload(); });
}

async function init() {
  halting.promise.catch(() => {});
  const saved = await ext.storage.local.get([ "me", "browserSites", "browserTasks" ]);
  AquamarineApi.applyPreferences(document.documentElement, saved.me?.account?.preferences);
  remembered = saved.browserSites ?? {};
  ({ server } = await AquamarineApi.settings());
  if (!AquamarineTasks.TASK_ID.test(id) || !server) {
    $("state").textContent = "No task";
    return;
  }
  schema = await (await fetch(ext.runtime.getURL("actions.json"))).json();
  await lockThisBrowser();
  await AquamarineTasks.forgetOld();
  record = (await AquamarineTasks.records())[id];
  if (record && record.server !== server) record = undefined;
  try {
    if (record) {
      task = await AquamarineTasks.resume(id, record.key);
    } else {
      task = await AquamarineTasks.start(id, given);
      const { origins: heldBefore = [] } = await ext.permissions.getAll();
      record = { key: task.key, server, heldBefore, last: "", sites: [], skipped: [], asked: [], begun: [], permissions: DEFAULTS, ...(task.sealed ? { secret: given } : {}) };
      await saveRecord();
    }
    if (given) history.replaceState(null, "", `#${id}`);
    if (!fits(task, schema.$defs.task)) throw new Error("Failed");
  } catch (e) {
    const refusals = { scope_required: "This sign-in can't run tasks", another_task_running: "Another task is running", already_started: "Already started in another browser", sealed_task: "Open this task from the Aquamarine app that started it" };
    $("state").textContent = refusals[e.code] ?? { 404: "No task", 410: "Ended" }[e.status] ?? AquamarineApi.describe(e);
    if (e.code === "scope_required" || e.message === "unauthorized" || e.message === "not_connected") askForSignIn();
    if (e.status === 410) await AquamarineTasks.forget(id);
    releaseLock();
    return;
  }
  // For the check on what is sent, also after this page was reopened.
  await AquamarineLogins.list();
  const { version = "" } = await ext.runtime.getBrowserInfo?.() ?? {};
  groupsWork = !version || Number.parseInt(version, 10) >= 139;
  const { id: own } = await ext.tabs.getCurrent();
  await ext.tabs.update(own, { autoDiscardable: false }).catch(() => {});

  document.title = task.title;
  $("title").textContent = task.title;
  $("request").textContent = task.request;
  task.sites = task.sites.filter((site) => siteOf(site.url) && !isOwnServer(site.url));
  showSites();
  showPermissions();
  $("setup").hidden = false;
  if (record.sites.length) await reopen();
}

// After the Task tab was closed or reloaded: the tabs that are still open, and
// Resume. Read numbers start above the old ones.
async function reopen() {
  const { [`tabs-${id}`]: old } = await ext.storage.session.get([ `tabs-${id}` ]);
  reads = Date.now() % 900000;
  group = old?.group;
  for (const { name, tabId, site } of old?.tabs ?? []) {
    tabCount = Math.max(tabCount, Number(name.slice(1)));
    if (await ext.tabs.get(tabId).catch(() => null)) tabs.set(name, { name, tabId, site, approved: new Set(), failedSignIns: new Set() });
  }
  // Without the access, the Allow button asks for it again.
  if (!await hasAccess(record.permissions.sites === "any" ? [ "https://*" ] : record.sites.map((site) => `https://${site}`))) return;
  link = connect();
  showSites();
  render();
}

$("setup").addEventListener("submit", (event) => {
  event.preventDefault();
  const addresses = chosenSites();
  allow(addresses.flatMap(patterns), addresses, false);
});
$("any").addEventListener("click", () => allow(EVERYWHERE, chosenSites(), true));
$("cancel").addEventListener("click", stop);
$("pause").addEventListener("click", () => pause("member"));
$("stop").addEventListener("click", stop);
$("resume").addEventListener("click", () => {
  setHalted("");
  link.send("resume");
});

init();
