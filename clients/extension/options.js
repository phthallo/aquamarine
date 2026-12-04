import { PREFERENCE_GROUPS, timezoneOptions } from "./preference_fields.js";

const $ = (id) => document.getElementById(id);
let poll;
let pollInterval = 6000;

async function init() {
  const settings = await AquamarineApi.settings();
  $("server").value = settings.server;
  $("token").value = settings.token;
  if (settings.server && settings.token) {
    await showConnected(settings.account);
  } else if (settings.server) {
    await showSignIn(settings.server);
  }

  $("server").addEventListener("change", async () => {
    const server = cleanServer();
    if (!server) return;
    const saved = await AquamarineApi.settings();
    if (saved.server === server) return;
    stopPolling();
    // The token belongs to the old server and must not be sent to this one.
    await AquamarineApi.save({ server, token: "", account: "" });
    $("token").value = "";
    await showSignIn(server);
  });

  $("github").addEventListener("click", () => startGithub());
  $("open-github").addEventListener("click", openGithub);
  $("disconnect").addEventListener("click", disconnect);

  $("form").addEventListener("submit", async (event) => {
    event.preventDefault();
    const server = cleanServer();
    const token = $("token").value.trim();
    if (!server || !token) return;
    setStatus("Connecting");
    try {
      if (!await allowServer(server)) return;
      await AquamarineApi.save({ server, token, account: "", scoped: false });
      await finishSignIn();
    } catch (e) {
      setStatus(describe(e), "error");
    }
  });
}

// Plain http only to this machine: anywhere else the token would cross the
// network unencrypted.
function cleanServer() {
  const value = $("server").value.trim().replace(/\/+$/, "");
  try {
    const url = new URL(value);
    if (url.protocol === "https:" || (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname))) return value;
  } catch {
    // Not an address yet.
  }
  if (value) setStatus("Use the server's https:// address; plain http works only for localhost.", "error");
  return "";
}

async function allowServer(server) {
  const granted = await ext.permissions.request({ origins: [ `${new URL(server).origin}/*` ] });
  if (!granted) setStatus("Allow access to the server to continue", "error");
  return granted;
}

async function showSignIn(server) {
  $("connected").hidden = true;
  $("signin").hidden = false;
  $("device").hidden = true;
  setStatus("");
  // Host permission is only asked for on a click, so this probe can fail on a
  // first visit; GitHub stays offered and the click reports any real error.
  $("github").hidden = false;
  try {
    const info = await AquamarineApi.server(server);
    $("github").hidden = !info.sign_in?.github;
    $("token-details").open = !info.sign_in?.github;
  } catch {}
}

// The token GitHub sign-in asks for works in one workspace, `account` or the
// person's oldest.
async function startGithub(account = "") {
  const server = cleanServer();
  if (!server || !await allowServer(server)) return;
  await AquamarineApi.save({ server, token: "", account: "", scoped: false });
  setStatus("");
  try {
    const device = await AquamarineApi.githubDevice(server);
    $("user-code").textContent = device.user_code;
    $("device").hidden = false;
    $("device").dataset.uri = device.verification_uri;
    $("github").hidden = true;
    stopPolling();
    // One second over GitHub's minimum; a poll that lands early gets a
    // slow_down, after which the token is withheld until the gap grows.
    pollInterval = ((device.interval || 5) + 1) * 1000;
    poll = setTimeout(() => pollGithub(server, device.device_code, account), pollInterval);
  } catch (e) {
    setStatus(describe(e), "error");
  }
}

async function openGithub() {
  await navigator.clipboard.writeText($("user-code").textContent).catch(() => {});
  ext.tabs.create({ url: $("device").dataset.uri });
}

async function pollGithub(server, deviceCode, account) {
  try {
    const result = await AquamarineApi.githubToken(server, deviceCode, account);
    if (!result.token) {
      if (result.status === "slow_down") pollInterval += 5000;
      poll = setTimeout(() => pollGithub(server, deviceCode, account), pollInterval);
      return;
    }
    stopPolling();
    await AquamarineApi.save({ server, token: result.token, account: "", scoped: true });
    await finishSignIn();
  } catch (e) {
    stopPolling();
    $("device").hidden = true;
    $("github").hidden = false;
    setStatus(describe(e), "error");
  }
}

function stopPolling() {
  if (poll) clearTimeout(poll);
  poll = undefined;
}

// A fresh identity has no profile yet; that is finished on the web, where the
// onboarding lives.
async function finishSignIn() {
  const me = await AquamarineApi.me();
  await AquamarineApi.save({ me, account: me.account.id });
  await ext.runtime.sendMessage({ type: "reschedule" });
  await showConnected(me.account.id);
}

async function showConnected(selected) {
  $("signin").hidden = true;
  $("device").hidden = true;
  try {
    const me = await AquamarineApi.me();
    AquamarineApi.applyPreferences(document.documentElement, me.account?.preferences);
    $("who").textContent = `Signed in as ${me.user.name}`;
    const select = $("account");
    select.replaceChildren(...me.accounts.map((a) => {
      const option = document.createElement("option");
      option.value = a.id;
      option.textContent = a.name;
      option.selected = a.id === (selected || me.account.id);
      return option;
    }));
    $("account-label").hidden = me.accounts.length < 2;
    const { server, scoped } = await AquamarineApi.settings();
    select.onchange = async () => {
      // A GitHub sign-in token works in one workspace only, so another
      // workspace needs a sign-in of its own.
      if (scoped) {
        const account = select.value;
        await disconnect();
        await startGithub(account);
        return;
      }
      await AquamarineApi.save({ account: select.value });
      await ext.runtime.sendMessage({ type: "reschedule" });
      await showConnected(select.value);
    };
    if (scoped) {
      const link = el("a", "Change preferences in Aquamarine");
      link.href = `${server}/${me.account.id}/app/settings`;
      link.target = "_blank";
      $("prefs").replaceChildren(link);
    } else {
      renderPreferences(me.account.preferences);
    }
    $("connected").hidden = false;
  } catch (e) {
    const { server } = await AquamarineApi.settings();
    await showSignIn(server);
    setStatus(e.message === "profile incomplete" ? `Finish setting up your profile at ${server} first.` : describe(e), "error");
  }
}

async function disconnect() {
  try { await AquamarineApi.request("DELETE", "/session"); } catch {}
  await AquamarineApi.save({ token: "", account: "", me: null, scoped: false });
  $("token").value = "";
  await showSignIn(cleanServer());
}

// The workspace preferences, one control each, saved as they change.
function renderPreferences(preferences) {
  const prefs = { ...preferences };
  $("prefs").replaceChildren(...PREFERENCE_GROUPS.map((group) => {
    const section = el("section");
    section.append(el("h2", group.name), ...group.fields.map((field) => prefRow(field, prefs)));
    return section;
  }));

  async function set(key, value) {
    try {
      const me = await AquamarineApi.updatePreferences({ [key]: value });
      Object.assign(prefs, me.account.preferences);
      await AquamarineApi.save({ me });
      AquamarineApi.applyPreferences(document.documentElement, me.account.preferences);
      setStatus("");
    } catch (e) {
      setStatus(describe(e), "error");
    }
  }

  function prefRow(field, prefs) {
    const current = prefs[field.key];
    const label = el("div");
    label.append(el("label", field.label));
    if (field.hint) label.append(el("div", field.hint, "hint"));
    const row = el("div", null, field.type === "css" ? "pref block" : "pref");
    row.append(label, prefControl(field, current, set));
    return row;
  }
}

function prefControl(field, current, set) {
  const input = (type, attrs, read) => {
    const node = el("input");
    node.type = type;
    Object.assign(node, attrs);
    node.addEventListener("change", () => set(field.key, read(node)));
    return node;
  };
  switch (field.type) {
    case "segment": {
      const wrap = el("span", null, "segment");
      for (const [value, label] of field.options) {
        const button = el("button", label);
        button.type = "button";
        button.setAttribute("aria-pressed", String(current === value));
        button.addEventListener("click", () => set(field.key, value));
        wrap.append(button);
      }
      return wrap;
    }
    case "accent": {
      const wrap = el("span", null, "swatches");
      for (const [name, color] of field.options) {
        const button = el("button", null, "swatch");
        button.type = "button";
        button.style.background = color;
        button.title = name;
        button.setAttribute("aria-label", name);
        button.setAttribute("aria-pressed", String(current === name));
        button.addEventListener("click", () => set(field.key, name));
        wrap.append(button);
      }
      return wrap;
    }
    case "select":
    case "timezone": {
      const node = el("select");
      for (const [value, label] of field.type === "timezone" ? timezoneOptions(current) : field.options) {
        const option = el("option", label);
        option.value = value;
        option.selected = value === current;
        node.append(option);
      }
      node.addEventListener("change", () => set(field.key, node.value));
      return node;
    }
    case "checks": {
      const chosen = Array.isArray(current) ? current : [];
      const wrap = el("span", null, "checks");
      for (const [value, label] of field.options) {
        const box = el("input");
        box.type = "checkbox";
        box.checked = chosen.includes(value);
        box.addEventListener("change", () => {
          const next = box.checked ? [...chosen, value] : chosen.filter((v) => v !== value);
          chosen.splice(0, chosen.length, ...next);
          set(field.key, [...next]);
        });
        const item = el("label");
        item.append(box, label);
        wrap.append(item);
      }
      return wrap;
    }
    case "time": return input("time", { value: current || "" }, (n) => n.value);
    case "number": {
      const wrap = el("span", null, "unit");
      wrap.append(input("number", { min: field.min, max: field.max, value: current ?? "" }, (n) => Number(n.value)), field.unit);
      return wrap;
    }
    case "check": return input("checkbox", { checked: current === true }, (n) => n.checked);
    case "css": {
      const node = el("textarea");
      node.rows = 4;
      node.spellcheck = false;
      node.value = current || "";
      node.addEventListener("change", () => set(field.key, node.value));
      return node;
    }
    default: return input("text", { value: current || "" }, (n) => n.value);
  }
}

function el(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function describe(e) {
  if (e.message === "unauthorized") return "Token rejected";
  if (e.message === "unreachable") return "Can't reach the server";
  return e.message;
}

function setStatus(text, kind = "") {
  $("status").textContent = text;
  $("status").className = kind;
}

init();
