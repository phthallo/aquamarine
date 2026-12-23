// The `aquamarine` object an extension sees. It runs inside the sandbox
// (a Web Worker in the app, the same realm in tests) and reaches the app
// only through `port`: every method is a message the host answers after
// checking the extension's scopes. Plain JavaScript so the worker can run
// it as is.
//
// Messages to the host: { t: "call", id, method, args }, { t: "register",
// what: "widget" | "command" | "view" | "tray" | "reading" | "style" | "toast", def },
// { t: "result", id, value | error }, { t: "ready" }, { t: "error", message }.
// Messages from the host: { t: "result", id, value | error }, { t: "render",
// id, kind, ctx }, { t: "view", id, view, ctx }, { t: "action", id, view,
// name, data, ctx }, { t: "command", id, command }, { t: "tray", id, row,
// text }, { t: "reading", id, reading, step: "preview" | "run", text },
// { t: "event", name, data }.
//
// This object is a convenience, not the security boundary: the host checks
// every message it receives, whatever code sent it.
import { createUi, Html } from "./ui.js";

export function createGuest(port, { manifest, methods, appVersion, apiVersion }) {
  let seq = 0;
  const pending = new Map();
  const widgets = new Map();
  const commands = new Map();
  const views = new Map();
  const listeners = new Map();
  const readings = new Map();
  let tray = null;

  const call = (method, args) => new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    port.post({ t: "call", id, method, args });
  });
  const fail = (error) => {
    const e = new Error(error && error.message ? error.message : "call failed");
    if (error && error.scope) e.scope = error.scope;
    return e;
  };
  const answer = (id, work) => Promise.resolve().then(work).then(
    (value) => port.post({ t: "result", id, value: value == null ? null : value instanceof Html ? value.source : value }),
    (e) => port.post({ t: "result", id, error: { message: String((e && e.message) || e) } })
  );

  port.onMessage((m) => {
    if (!m || typeof m !== "object") return;
    if (m.t === "result") {
      const p = pending.get(m.id);
      if (!p) return;
      pending.delete(m.id);
      m.error ? p.reject(fail(m.error)) : p.resolve(m.value);
    } else if (m.t === "render") {
      answer(m.id, () => { const w = widgets.get(m.kind); return w ? w.render(m.ctx) : ""; });
    } else if (m.t === "view") {
      answer(m.id, () => { const v = views.get(m.view); return v ? v.render(m.ctx) : ""; });
    } else if (m.t === "action") {
      answer(m.id, () => {
        const builder = ui.act(m.name, m.data, m.ctx);
        if (builder.handled) return builder.value;
        const v = views.get(m.view);
        if (v && v.action) return v.action(m.name, m.data, m.ctx);
      });
    } else if (m.t === "command") {
      answer(m.id, () => { const c = commands.get(m.command); if (c) return c.run(); });
    } else if (m.t === "tray") {
      answer(m.id, () => { if (tray && tray.id === m.row) return tray.answer(m.text); });
    } else if (m.t === "reading") {
      answer(m.id, () => {
        const r = readings.get(m.reading);
        if (!r) return null;
        if (m.step === "run") return r.run(m.text);
        return r.preview ? r.preview(m.text) : null;
      });
    } else if (m.t === "event") {
      for (const fn of listeners.get(m.name) || []) {
        try { fn(m.data); } catch (e) { port.post({ t: "error", message: String((e && e.message) || e) }); }
      }
    }
  });

  const namespaces = {};
  for (const name of methods) {
    const [space, fn] = name.split(".");
    (namespaces[space] ||= {})[fn] = (...args) => call(name, args);
  }
  const text = (value, what) => {
    if (typeof value !== "string" || !value) throw new Error(`${what} must be a non-empty string`);
    return value;
  };

  namespaces.widgets = {
    register(def) {
      if (!def || typeof def.render !== "function") throw new Error("a widget needs a render function");
      const kind = text(def.kind, "widget kind");
      widgets.set(kind, def);
      port.post({ t: "register", what: "widget", def: { kind, name: text(def.name, "widget name") } });
    }
  };
  namespaces.views = {
    register(def) {
      if (!def || typeof def.render !== "function") throw new Error("a view needs a render function");
      if (def.action != null && typeof def.action !== "function") throw new Error("a view's action must be a function");
      const id = text(def.id, "view id");
      views.set(id, def);
      port.post({ t: "register", what: "view", def: { id, name: text(def.name, "view name"), icon: typeof def.icon === "string" ? def.icon : "", wide: def.wide === true, ink: def.ink === true } });
    },
    toast(toast) { port.post({ t: "register", what: "toast", def: toast }); }
  };
  namespaces.commands = {
    register(def) {
      if (!def || typeof def.run !== "function") throw new Error("a command needs a run function");
      const id = text(def.id, "command id");
      commands.set(id, def);
      port.post({ t: "register", what: "command", def: { id, name: text(def.name, "command name") } });
    }
  };
  namespaces.tray = {
    offer(def) {
      if (!def || typeof def.answer !== "function") throw new Error("a tray row needs an answer function");
      tray = def;
      port.post({ t: "register", what: "tray", def: { id: text(def.id, "tray row id"), text: text(def.text, "tray row text"), placeholder: typeof def.placeholder === "string" ? def.placeholder : "", solo: def.solo === true } });
    },
    withdraw() {
      tray = null;
      port.post({ t: "register", what: "tray", def: null });
    }
  };
  namespaces.readings = {
    register(def) {
      if (!def || typeof def.run !== "function") throw new Error("a reading needs a run function");
      if (def.preview != null && typeof def.preview !== "function") throw new Error("a reading's preview must be a function");
      const id = text(def.id, "reading id");
      if (!(manifest.readings || []).some((r) => r && r.keyword === id)) throw new Error(`reading ${id} must be a keyword in the manifest's readings`);
      readings.set(id, def);
      port.post({ t: "register", what: "reading", def: { id } });
    }
  };
  namespaces.events = {
    on(name, fn) {
      text(name, "event name");
      if (typeof fn !== "function") throw new Error("an event handler must be a function");
      const list = listeners.get(name) || [];
      list.push(fn);
      listeners.set(name, list);
      return () => { const i = list.indexOf(fn); if (i >= 0) list.splice(i, 1); };
    }
  };
  const ui = createUi({ call, collections: manifest.collections || {}, registerView: namespaces.views.register, registerStyle: (css) => port.post({ t: "register", what: "style", def: { css } }) });
  namespaces.ui = ui.api;
  for (const space of Object.values(namespaces)) Object.freeze(space);
  const { collections, ...about } = manifest;
  return Object.freeze({ apiVersion, app: Object.freeze({ version: appVersion }), manifest: Object.freeze(about), ...namespaces });
}

// Runs the extension's own code with `aquamarine` as its only binding.
// `code` is a function where the page may not run code from text.
export function runExtension(api, code, port) {
  try {
    (typeof code === "function" ? code : new Function("aquamarine", code))(api);
    port.post({ t: "ready" });
  } catch (e) {
    port.post({ t: "error", message: String((e && e.message) || e) });
  }
}
