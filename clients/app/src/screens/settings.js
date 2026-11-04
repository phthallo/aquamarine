import { h, replace, attempt, confirm } from "../dom.js";
import { fmtRelative } from "../format.js";
import { openExternal } from "../platform.js";
import { newWorkspace } from "./gate.js";

const ACCENTS = { blue: "#2f6fed", teal: "#0f8f8a", green: "#2e9d4f", amber: "#d08a00", rose: "#d8456e", violet: "#7a4de8", gray: "#6b7280" };

export function settingsScreen(store) {
  const el = h("div.page.settings");

  function set(key, value) {
    return attempt(() => store.updatePreferences({ [key]: value }));
  }

  function segment(key, options) {
    const current = store.pref(key);
    return h("span.segment", options.map(([value, label]) =>
      h("button", { "aria-pressed": current === value, onclick: () => set(key, value) }, label)));
  }

  function row(label, control, hint) {
    return h("div.row", [h("div", [h("label", label), hint ? h("div.hint", hint) : null]), control]);
  }

  function draw() {
    const accent = store.pref("accent");
    replace(el,
      h("header", h("h1", "Settings")),
      h("div.group", [
        h("h2", "Workspace"),
        row(store.workspaceName, h("div.row", [
          store.accounts.length > 1
            ? h("select", { onchange: (e) => store.switchWorkspace(e.target.value) },
              store.accounts.map((a) => h("option", { value: a.id, selected: a.id === store.accountId }, a.name)))
            : null,
          h("button.btn.small", { onclick: () => newWorkspace(store) }, "New workspace")
        ]), store.userName)
      ]),
      h("div.group", [
        h("h2", "Appearance"),
        row("Theme", segment("theme", [["system", "System"], ["light", "Light"], ["dark", "Dark"]])),
        row("Accent", h("div.swatches", Object.entries(ACCENTS).map(([name, color]) =>
          h("button.swatch", { style: { background: color }, "aria-pressed": accent === name, "aria-label": name, title: name, onclick: () => set("accent", name) })))),
        row("Font", segment("font", [["sans", "Sans"], ["serif", "Serif"], ["mono", "Mono"]])),
        row("Density", segment("density", [["comfortable", "Comfortable"], ["compact", "Compact"]])),
        row("Time", segment("time_format", [["24h", "24h"], ["12h", "12h"]])),
        row("Start on", segment("start_page", [["today", "Today"], ["inbox", "Inbox"], ["routines", "Routines"], ["pages", "Pages"]]))
      ]),
      h("div.group", [
        h("h2", "Sync"),
        row("Server", h("span.muted", store.server)),
        row("Last sync", h("div.row", [
          h("span.muted", store.syncedAt ? fmtRelative(store.syncedAt.toISOString()) : "never"),
          h("button.btn.small", { onclick: () => store.refresh(), disabled: store.syncing }, store.syncing ? "Syncing" : "Sync now")
        ]), store.error)
      ]),
      h("div.group", [
        h("h2", "Account"),
        row("All settings", h("button.btn.small", { onclick: () => openExternal(`${store.server}/${store.accountId}/settings`) }, "Open in browser"), "Projects, routines, integrations and more"),
        row("Signed in as " + store.userName, h("button.btn-danger.small", { onclick: signOut }, "Sign out"))
      ])
    );
  }

  async function signOut() {
    if (await confirm("Sign out of this device?", { action: "Sign out", danger: true })) store.signOut();
  }

  draw();
  return { el, update: draw };
}
