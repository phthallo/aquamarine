import { h, replace, attempt, dialog } from "../dom.js";
import { openExternal } from "../platform.js";

// Screens before the workspace: server address, sign-in, first-run profile
// and workspace choice. Each returns { el } for the root to mount.

function gate(...children) {
  return h("div.gate", h("div.card", children));
}

export function setupScreen(store) {
  const input = h("input", { type: "url", id: "server", value: "https://", autofocus: true, spellcheck: false, autocomplete: "off" });
  const error = h("div.error");
  const button = h("button.btn-primary", { onclick: save }, "Continue");

  async function save() {
    const url = input.value.trim();
    let ok = false;
    try {
      const u = new URL(url);
      ok = /^https?:$/.test(u.protocol) && u.hostname !== "";
    } catch {
      ok = false;
    }
    if (!ok) {
      error.textContent = "Enter the address of your Aquamarine server, starting with https://";
      return;
    }
    error.textContent = "";
    button.disabled = true;
    try {
      await store.setServer(url);
    } catch (e) {
      error.textContent = e.message;
    } finally {
      button.disabled = false;
    }
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });

  const el = gate([
    h("h1", "Aquamarine"),
    h("div.brand", "Connect to your server"),
    h("div.field", [h("label", { htmlFor: "server" }, "Server"), input, error]),
    button
  ]);
  return { el };
}

// Sign-in: GitHub's device flow when the server offers it, a one-time email
// code otherwise. The server is probed first when its methods are not known.
export function signInScreen(store) {
  const el = h("div.gate");
  let pollTimer = null;
  let step = "probe";
  let device = null;
  let interval = 5000;
  let email = "";
  let error = "";

  function set(next) {
    step = next;
    error = "";
    draw();
  }

  async function probe() {
    try {
      await store.setServer(store.server);
      begin();
    } catch (e) {
      error = e.message;
      draw();
    }
  }

  // The first step after the server's methods are known. GitHub alone goes
  // straight to the device flow.
  function begin() {
    if (store.githubSignIn && store.emailSignIn) set("start");
    else if (store.githubSignIn) startGithub();
    else set("email");
  }

  async function startGithub() {
    set("github");
    try {
      device = await store.githubDeviceCode();
      interval = (Number(device.interval) || 5) * 1000 + 1000;
      draw();
      openExternal(device.verification_uri);
      schedulePoll(interval);
    } catch (e) {
      error = e.message;
      draw();
    }
  }

  function schedulePoll(ms) {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(poll, ms);
  }

  async function poll() {
    const polled = device;
    if (!polled) return;
    try {
      const result = await store.githubPoll(polled.device_code);
      // Back or a fresh code while the request was out: this poll is over.
      if (result === "done" || device !== polled) return;
      if (result === "slow_down") interval += 5000;
      schedulePoll(interval);
    } catch (e) {
      error = e.message;
      device = null;
      draw();
    }
  }

  async function sendCode(address) {
    email = address.trim();
    if (!email) return;
    if (await attempt(() => store.requestCode(email))) set("code");
  }

  async function redeem(code) {
    if (!code.trim()) return;
    await attempt(() => store.redeemCode(code.trim()));
  }

  function draw() {
    const back = h("button.btn-quiet.small", { onclick: () => { clearTimeout(pollTimer); device = null; set("start"); } }, "Back");
    const change = h("button.link", { onclick: () => store.clearServer() }, "Change server");
    const err = error ? h("div.error", error) : null;
    let body;

    if (step === "probe") {
      body = error
        ? [h("div.error", error), h("div.row", [h("button.btn-primary", { onclick: () => { error = ""; draw(); probe(); } }, "Try again"), change])]
        : [h("div.muted", [h("span.spinner"), "Connecting"])];
    } else if (step === "start") {
      body = [
        h("button.btn-primary", { onclick: startGithub }, "Sign in with GitHub"),
        h("button.btn", { onclick: () => set("email") }, "Sign in with email"),
        err, change
      ];
    } else if (step === "github") {
      body = device
        ? [
          h("p", "Enter this code on GitHub"),
          h("div.code", device.user_code),
          h("div.muted", [h("span.spinner"), "Waiting for GitHub"]),
          h("div.row", [
            h("button.btn", { onclick: () => openExternal(device.verification_uri) }, "Open GitHub"),
            store.emailSignIn ? back : change
          ]),
          err
        ]
        : [
          error ? err : h("div.muted", [h("span.spinner"), "Contacting GitHub"]),
          h("div.row", [
            error ? h("button.btn-primary", { onclick: startGithub }, "Try again") : null,
            store.emailSignIn ? back : change
          ])
        ];
    } else if (step === "email") {
      const input = h("input", { type: "email", id: "email", value: email, autofocus: true, autocomplete: "email" });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") sendCode(input.value); });
      body = [
        h("div.field", [h("label", { htmlFor: "email" }, "Email"), input]),
        h("button.btn-primary", { onclick: () => sendCode(input.value) }, "Send code"),
        err,
        h("div.row", [store.githubSignIn ? back : null, change])
      ];
    } else if (step === "code") {
      const input = h("input", { type: "text", id: "code", inputMode: "numeric", autofocus: true, autocomplete: "one-time-code", spellcheck: false });
      input.addEventListener("keydown", (e) => { if (e.key === "Enter") redeem(input.value); });
      body = [
        h("p.muted", `Code sent to ${email}`),
        h("div.field", [h("label", { htmlFor: "code" }, "Code"), input]),
        h("button.btn-primary", { onclick: () => redeem(input.value) }, "Sign in"),
        err,
        h("div.row", [h("button.btn-quiet.small", { onclick: () => set("email") }, "Back")])
      ];
    }

    replace(el, h("div.card", [h("h1", "Aquamarine"), h("div.brand", store.server), h("div.stack", body)]));
    el.querySelector("[autofocus]")?.focus();
  }

  if (store.signInKnown) begin();
  else {
    draw();
    probe();
  }

  return { el, dispose: () => { clearTimeout(pollTimer); device = null; } };
}

export function profileScreen(store) {
  const input = h("input", { type: "text", id: "name", autofocus: true, autocomplete: "name" });
  const button = h("button.btn-primary", { onclick: save }, "Continue");
  async function save() {
    const name = input.value.trim();
    if (!name) return;
    button.disabled = true;
    await attempt(() => store.createProfile(name));
    button.disabled = false;
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  const el = gate([
    h("h1", "What should we call you?"),
    h("div.brand", "This makes your account and first workspace"),
    h("div.field", [h("label", { htmlFor: "name" }, "Name"), input]),
    h("div.row", [button, h("button.btn-quiet", { onclick: () => store.signOut() }, "Sign out")])
  ]);
  return { el };
}

// Several workspaces, or none yet.
export function workspacesScreen(store) {
  const el = h("div.gate");
  function draw() {
    const list = store.accounts.length
      ? h("div.list", store.accounts.map((a) => h("button", { onclick: () => store.chooseWorkspace(a.id) }, a.name)))
      : null;
    replace(el, h("div.card", [
      h("h1", store.accounts.length ? "Workspaces" : "Name your workspace"),
      list,
      store.accounts.length ? h("button.btn", { onclick: () => newWorkspace(store) }, "New workspace") : newWorkspaceForm(store),
      h("div.row", [h("button.btn-quiet.small", { onclick: () => store.signOut() }, "Sign out")])
    ]));
  }
  draw();
  return { el, update: draw };
}

function newWorkspaceForm(store, close) {
  const input = h("input", { type: "text", id: "workspace", autofocus: true });
  const button = h("button.btn-primary", { onclick: save }, "Create");
  async function save() {
    const name = input.value.trim();
    if (!name) return;
    button.disabled = true;
    if (await attempt(() => store.createWorkspace(name))) close?.();
    button.disabled = false;
  }
  input.addEventListener("keydown", (e) => { if (e.key === "Enter") save(); });
  return h("div.stack.tight", [h("div.field", [h("label", { htmlFor: "workspace" }, "Workspace name"), input]), button]);
}

export function newWorkspace(store) {
  return dialog((close) => h("div.stack", [h("h2", "New workspace"), newWorkspaceForm(store, close)]));
}
