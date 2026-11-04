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
    stopPolling();
    await AquamarineApi.save({ server });
    await showSignIn(server);
  });

  $("github").addEventListener("click", startGithub);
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
      await AquamarineApi.save({ server, token, account: "", cursor: 0 });
      await finishSignIn();
    } catch (e) {
      setStatus(describe(e), "error");
    }
  });
}

function cleanServer() {
  const value = $("server").value.trim().replace(/\/+$/, "");
  try {
    return new URL(value).origin ? value : "";
  } catch {
    return "";
  }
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

async function startGithub() {
  const server = cleanServer();
  if (!server || !await allowServer(server)) return;
  await AquamarineApi.save({ server, token: "", account: "" });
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
    poll = setTimeout(() => pollGithub(server, device.device_code), pollInterval);
  } catch (e) {
    setStatus(describe(e), "error");
  }
}

async function openGithub() {
  await navigator.clipboard.writeText($("user-code").textContent).catch(() => {});
  ext.tabs.create({ url: $("device").dataset.uri });
}

async function pollGithub(server, deviceCode) {
  try {
    const result = await AquamarineApi.githubToken(server, deviceCode);
    if (!result.token) {
      if (result.status === "slow_down") pollInterval += 5000;
      poll = setTimeout(() => pollGithub(server, deviceCode), pollInterval);
      return;
    }
    stopPolling();
    await AquamarineApi.save({ server, token: result.token, account: "", cursor: 0 });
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
    select.onchange = async () => {
      await AquamarineApi.save({ account: select.value, cursor: 0 });
      await ext.runtime.sendMessage({ type: "reschedule" });
    };
    $("connected").hidden = false;
  } catch (e) {
    const { server } = await AquamarineApi.settings();
    await showSignIn(server);
    setStatus(e.message === "profile incomplete" ? `Finish setting up your profile at ${server} first.` : describe(e), "error");
  }
}

async function disconnect() {
  try { await AquamarineApi.request("DELETE", "/session"); } catch {}
  await AquamarineApi.save({ token: "", account: "", cursor: 0, me: null });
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

init();
