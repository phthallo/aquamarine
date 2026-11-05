// The `aquamarine` object an extension sees. It runs inside the sandbox
// (a Web Worker in the app, the same realm in tests) and reaches the app
// only through `port`: every method is a message the host answers after
// checking the extension's scopes. Plain JavaScript so the worker can run
// it as is.
//
// Messages to the host: { t: "call", id, method, args }, { t: "register",
// what: "widget" | "command" | "view", def }, { t: "result", id, value | error },
// { t: "ready" }, { t: "error", message }.
// Messages from the host: { t: "result", id, value | error }, { t: "render",
// id, kind, ctx }, { t: "view", id, view, ctx }, { t: "action", id, view,
// name, data, ctx }, { t: "command", id, command }, { t: "event", name, data }.
//
// This object is a convenience, not the security boundary: the host checks
// every message it receives, whatever code sent it.

export function createGuest(port, { manifest, methods, appVersion, apiVersion }) {
  let seq = 0;
  const pending = new Map();
  const widgets = new Map();
  const commands = new Map();
  const views = new Map();
  const listeners = new Map();
  const lists = new Map();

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
    (value) => port.post({ t: "result", id, value: value == null ? null : value }),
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
        const [prefix, listId, what] = String(m.name).split(":");
        if (prefix === LIST_ACTION && lists.has(listId)) return lists.get(listId).act(what, m.data || {});
        const v = views.get(m.view);
        if (v && v.action) return v.action(m.name, m.data, m.ctx);
      });
    } else if (m.t === "command") {
      answer(m.id, () => { const c = commands.get(m.command); if (c) return c.run(); });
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
      port.post({ t: "register", what: "view", def: { id, name: text(def.name, "view name"), icon: typeof def.icon === "string" ? def.icon : "" } });
    }
  };
  namespaces.commands = {
    register(def) {
      if (!def || typeof def.run !== "function") throw new Error("a command needs a run function");
      const id = text(def.id, "command id");
      commands.set(id, def);
      port.post({ t: "register", what: "command", def: { id, name: text(def.name, "command name") } });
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
  namespaces.ui = {
    list(def) {
      const control = createList(def);
      if (lists.has(control.id)) throw new Error(`a list called ${control.id} already exists`);
      lists.set(control.id, control);
      return control.api;
    }
  };
  for (const space of Object.values(namespaces)) Object.freeze(space);
  return Object.freeze({ apiVersion, app: Object.freeze({ version: appVersion }), manifest: Object.freeze({ ...manifest }), ...namespaces });
}

// Actions named "list:<id>:<search|sort|filter|clear>" belong to the list
// toolbar and never reach the view's own `action`.
const LIST_ACTION = "list";

function escapeHtml(value) {
  return String(value ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

function strings(node, out = []) {
  if (typeof node === "string") out.push(node);
  else if (Array.isArray(node)) for (const v of node) strings(v, out);
  else if (node && typeof node === "object") for (const v of Object.values(node)) strings(v, out);
  return out;
}

// A search box, sort menu and filter menus for a list of records. The state
// lives in the extension for as long as it runs, like any module variable.
function createList(def) {
  if (!def || typeof def !== "object") throw new Error("a list needs a definition");
  const id = def.id;
  if (typeof id !== "string" || !/^[a-z0-9_-]+$/.test(id)) throw new Error("a list id must be lowercase letters, digits, - and _");
  const sorts = Array.isArray(def.sorts) ? def.sorts : [];
  const filters = Array.isArray(def.filters) ? def.filters : [];
  for (const s of sorts) if (!s || typeof s.id !== "string" || typeof s.key !== "function") throw new Error("a sort needs an id and a key function");
  for (const f of filters) if (!f || typeof f.id !== "string" || typeof f.match !== "function") throw new Error("a filter needs an id and a match function");
  const text = typeof def.text === "function" ? def.text : (item) => strings(item && item.data);
  const state = { search: "", sort: sorts[0] ? sorts[0].id : "", filters: {} };
  const action = (what) => `${LIST_ACTION}:${id}:${what}`;

  function act(what, data) {
    const value = String(data.value ?? data.query ?? "").trim();
    if (what === "search") state.search = value;
    else if (what === "sort" && sorts.some((s) => s.id === value)) state.sort = value;
    else if (what === "clear") { state.search = ""; state.filters = {}; }
    else if (what.startsWith("filter-")) {
      const filterId = what.slice(7);
      if (filters.some((f) => f.id === filterId)) {
        if (value) state.filters[filterId] = value;
        else delete state.filters[filterId];
      }
    }
  }

  function compare(sort) {
    const dir = sort.desc ? -1 : 1;
    return (a, b) => {
      const x = sort.key(a);
      const y = sort.key(b);
      // Items without a value go last whichever way the sort runs.
      if (x == null || x === "") return y == null || y === "" ? 0 : 1;
      if (y == null || y === "") return -1;
      if (typeof x === "string" && typeof y === "string") return dir * x.localeCompare(y, undefined, { sensitivity: "base", numeric: true });
      return dir * (x < y ? -1 : x > y ? 1 : 0);
    };
  }

  function apply(items) {
    const all = Array.isArray(items) ? items : [];
    const needle = state.search.toLowerCase();
    let out = all.filter((item) => filters.every((f) => !state.filters[f.id] || f.match(item, state.filters[f.id])));
    if (needle) out = out.filter((item) => text(item).some((t) => String(t ?? "").toLowerCase().includes(needle)));
    const sort = sorts.find((s) => s.id === state.sort);
    if (sort) out = out.slice().sort(compare(sort));
    const active = !!needle || Object.keys(state.filters).length > 0;
    return { items: out, active, toolbar: toolbar(all, active) };
  }

  function toolbar(all, active) {
    const placeholder = escapeHtml(def.placeholder || "Search");
    const select = (what, label, options, current) =>
      `<select data-action="${action(what)}" aria-label="${escapeHtml(label)}">` +
      options.map((o) => `<option value="${escapeHtml(o.value)}"${String(o.value) === current ? " selected" : ""}>${escapeHtml(o.label)}</option>`).join("") +
      `</select>`;
    const filterMenus = filters.map((f) => {
      const options = typeof f.options === "function" ? f.options(all) : f.options || [];
      if (!options.length && !state.filters[f.id]) return "";
      const list = options.map((o) => (typeof o === "string" ? { value: o, label: o } : o));
      return select(`filter-${f.id}`, f.label || f.id, [{ value: "", label: f.all || `Any ${String(f.label || f.id).toLowerCase()}` }, ...list], state.filters[f.id] || "");
    }).join("");
    const sortMenu = sorts.length > 1 ? select("sort", "Sort by", sorts.map((s) => ({ value: s.id, label: s.label || s.id })), state.sort) : "";
    return `<div class="ext-toolbar">` +
      `<form class="ext-search" data-action="${action("search")}" role="search"><input type="search" name="query" value="${escapeHtml(state.search)}" placeholder="${placeholder}" aria-label="${placeholder}"></form>` +
      filterMenus + sortMenu +
      (active ? `<button type="button" class="btn small" data-action="${action("clear")}">Clear</button>` : "") +
      `</div>`;
  }

  const api = Object.freeze({
    apply,
    get search() { return state.search; },
    get sort() { return state.sort; },
    filter(filterId) { return state.filters[filterId] || ""; },
    clearAction: action("clear")
  });
  return { id, act, api };
}

// Runs the extension's own code with `aquamarine` as its only binding.
export function runExtension(api, code, port) {
  try {
    new Function("aquamarine", code)(api);
    port.post({ t: "ready" });
  } catch (e) {
    port.post({ t: "error", message: String((e && e.message) || e) });
  }
}
