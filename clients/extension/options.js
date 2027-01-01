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
  } else {
    $("signin").hidden = $("github").hidden = false;
  }

  $("server").addEventListener("change", async () => {
    const server = cleanServer();
    if (!server) return;
    const saved = await AquamarineApi.settings();
    if (saved.server === server) return;
    stopPolling();
    // The token belongs to the old server and must not be sent to this one.
    await AquamarineApi.save({ server, token: "", account: "", signedOut: false });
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
  // Firefox never matches a pattern with a port in it.
  const { protocol, hostname } = new URL(server);
  const granted = await ext.permissions.request({ origins: [ `${protocol}//${hostname}/*` ] });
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
    // Pressing GitHub right after typing the address can show the code first.
    if (!$("device").hidden) return;
    $("github").hidden = !info.sign_in?.github;
    $("token-details").open = !info.sign_in?.github;
  } catch {}
}

// The token GitHub sign-in asks for works in one workspace: `account`, the one
// from before the last sign-in was lost, or the person's oldest.
async function startGithub(account = "") {
  if (!$("server").reportValidity()) return;
  const server = cleanServer();
  if (!server || !await allowServer(server)) return;
  account ||= (await AquamarineApi.settings()).account;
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
    $("settings").href = `${server}/${me.account.id}/app/settings`;
    $("connected").hidden = false;
  } catch (e) {
    const { server } = await AquamarineApi.settings();
    await showSignIn(server);
    setStatus(e.message === "profile incomplete" ? `Finish setting up your profile at ${server} first.` : describe(e), "error");
  }
}

async function disconnect() {
  try { await AquamarineApi.request("DELETE", "/session"); } catch {}
  await AquamarineApi.save({ token: "", account: "", me: null, scoped: false, signedOut: false });
  $("token").value = "";
  await showSignIn(cleanServer());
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

// What browser tasks keep: choices remembered for a site, and saved logins.
const CHOICES = { send: "Send forms", commit: "Add to basket, accept terms", sign_in: "Sign in", delete: "Delete" };

function rows(list, entries) {
  $(list).replaceChildren(...entries.map(([ name, detail, remove ]) => {
    const row = document.createElement("li");
    const button = Object.assign(document.createElement("button"), { type: "button", className: "btn", textContent: "Remove", ariaLabel: `Remove ${name}` });
    button.addEventListener("click", async () => {
      await remove();
      await showBrowserTasks();
    });
    row.append(Object.assign(document.createElement("span"), { className: "title", textContent: name }), Object.assign(document.createElement("span"), { textContent: detail }), button);
    return row;
  }));
  $(`${list}-section`).hidden = entries.length === 0;
}

async function showBrowserTasks() {
  const { browserSites = {} } = await ext.storage.local.get([ "browserSites" ]);
  rows("sites", Object.entries(browserSites).map(([ site, kinds ]) => [ site, Object.keys(kinds).map((kind) => CHOICES[kind]).join(", "), async () => {
    const { browserSites: { [site]: _, ...rest } } = await ext.storage.local.get([ "browserSites" ]);
    await ext.storage.local.set({ browserSites: rest });
    const kept = AquamarineTasks.patterns((await AquamarineApi.settings()).server || "http://localhost");
    await ext.permissions.remove({ origins: AquamarineTasks.patterns(`http://${site}`).filter((pattern) => !kept.includes(pattern)) }).catch(() => {});
  } ]));
  rows("logins", (await AquamarineLogins.list()).map(({ origin, username }) => [ new URL(origin).host, username, () => AquamarineLogins.remove(origin) ]));
}
$("remove-logins").addEventListener("click", async () => {
  await AquamarineLogins.removeAll();
  await showBrowserTasks();
});

init();
showBrowserTasks();
