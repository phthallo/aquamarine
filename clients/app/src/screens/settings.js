import { h, replace, attempt, confirm } from "../dom.js";
import { fmtRelative } from "../format.js";
import { openExternal } from "../platform.js";
import { newWorkspace } from "./gate.js";
import { PREFERENCE_GROUPS, timezoneOptions } from "views/preference_fields";

export function settingsScreen(store) {
  const el = h("div.page.settings");

  function set(key, value) {
    return attempt(() => store.updatePreferences({ [key]: value }));
  }

  function row(label, control, hint, block = false) {
    return h("div.row", { class: block ? "block" : "" }, [h("div", [h("label", label), hint ? h("div.hint", hint) : null]), control]);
  }

  function segment(field, current) {
    return h("span.segment", field.options.map(([value, label]) =>
      h("button", { type: "button", "aria-pressed": String(current === value), onclick: () => set(field.key, value) }, label)));
  }

  function select(field, current, options = field.options) {
    return h("select", { onchange: (e) => set(field.key, e.target.value) },
      options.map(([value, label]) => h("option", { value, selected: value === current }, label)));
  }

  function checks(field, current) {
    const chosen = Array.isArray(current) ? current : [];
    return h("div.checks", field.options.map(([value, label]) => h("label", [
      h("input", {
        type: "checkbox", checked: chosen.includes(value),
        onchange: (e) => set(field.key, e.target.checked ? [...chosen, value] : chosen.filter((v) => v !== value))
      }),
      label
    ])));
  }

  function control(field) {
    const current = store.preferences[field.key];
    switch (field.type) {
      case "segment": return segment(field, current);
      case "select": return select(field, current);
      case "timezone": return select(field, current, timezoneOptions(current));
      case "accent": return h("div.swatches", field.options.map(([name, color]) =>
        h("button.swatch", { type: "button", style: { background: color }, "aria-pressed": String(current === name), "aria-label": name, title: name, onclick: () => set(field.key, name) })));
      case "checks": return checks(field, current);
      case "time": return h("input", { type: "time", value: current || "", onchange: (e) => set(field.key, e.target.value) });
      case "number": return h("span.unit", [
        h("input", { type: "number", min: field.min, max: field.max, value: current ?? "", onchange: (e) => set(field.key, Number(e.target.value)) }),
        field.unit
      ]);
      case "check": return h("input", { type: "checkbox", checked: current === true, onchange: (e) => set(field.key, e.target.checked) });
      case "css": return h("textarea", { rows: 4, spellcheck: false, value: current || "", onchange: (e) => set(field.key, e.target.value) });
      default: return h("input", { type: "text", value: current || "", onchange: (e) => set(field.key, e.target.value) });
    }
  }

  function draw() {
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
      PREFERENCE_GROUPS.map((group) => h("div.group", [
        h("h2", group.name),
        group.fields.map((field) => row(field.label, control(field), field.hint, field.type === "css"))
      ])),
      h("div.group", [
        h("h2", "Sync"),
        row("Server", h("span.muted", store.server)),
        row("Last sync", h("div.row", [
          h("span.muted", store.syncedAt ? fmtRelative(store.syncedAt.toISOString()) : "never"),
          h("button.btn.small", { onclick: () => store.refresh(), disabled: store.syncing }, store.syncing ? "Syncing" : "Sync now")
        ]), store.error)
      ]),
      vaultGroup(),
      h("div.group", [
        h("h2", "Account"),
        row("Members, devices and integrations", h("button.btn.small", { onclick: () => openExternal(`${store.server}/${store.accountId}/settings`) }, "Open in browser")),
        row("Signed in as " + store.userName, h("button.btn-danger.small", { onclick: signOut }, "Sign out"))
      ])
    );
  }

  // The local Markdown mirror, on hosts that can reach a folder.
  function vaultGroup() {
    const vault = store.vault;
    if (!vault?.available) return null;
    const status = vault.error ? vault.error : vault.busy ? "Writing" : vault.mirroredAt ? "Mirrored " + fmtRelative(vault.mirroredAt.toISOString()) : "Not mirrored yet";
    return h("div.group", [
      h("h2", "Local vault"),
      vault.enabled
        ? row("Folder", h("div.row", [
          h("span.muted", vault.path),
          h("button.btn.small", { onclick: () => vault.run(), disabled: vault.busy }, "Mirror now"),
          h("button.btn.small", { onclick: () => vault.close() }, "Stop")
        ]), status)
        : row("Folder", h("button.btn.small", { onclick: chooseVault }, "Choose folder"),
          "Notes and tasks are kept as Markdown in the folder and open as an Obsidian vault. Notes edited there are sent to the server.")
    ]);
  }

  async function chooseVault() {
    const path = await store.vault.fs.pickFolder();
    if (path) await attempt(() => store.vault.open(path));
  }

  async function signOut() {
    if (await confirm("Sign out of this device?", { action: "Sign out", danger: true })) store.signOut();
  }

  draw();
  return { el, update: draw };
}
