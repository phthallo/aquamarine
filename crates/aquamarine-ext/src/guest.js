// The `aquamarine` object an extension sees, built once per sandbox before
// the extension's code runs. It reaches the app only through `host`, whose
// functions answer JSON text. The scope checks are in Rust, on the other
// side of `host.call`: this object is a convenience, not the boundary.
(function (host, about, methods, kinds) {
  "use strict";
  const widgets = new Map();
  const views = new Map();
  const commands = new Map();
  const listeners = new Map();

  const answer = (json) => {
    const reply = JSON.parse(json);
    if (reply.error !== undefined) {
      const e = new Error(reply.error);
      if (reply.scope) e.scope = reply.scope;
      throw e;
    }
    return reply.value;
  };
  const call = (name, args) =>
    new Promise((resolve) => resolve(answer(host.call(name, JSON.stringify(args)))));
  const text = (value, what) => {
    if (typeof value !== "string" || !value) throw new Error(`${what} must be a non-empty string`);
    return value;
  };
  const fn = (value, what) => {
    if (typeof value !== "function") throw new Error(`${what} must be a function`);
    return value;
  };

  const spaces = {};
  for (const name of methods) {
    const [space, method] = name.split(".");
    (spaces[space] ||= {})[method] = (...args) => call(name, args);
  }

  spaces.widgets = {
    register(def) {
      fn(def && def.render, "a widget's render");
      if (def.action != null) fn(def.action, "a widget's action");
      const kind = text(def.kind, "widget kind");
      answer(host.register("widget", JSON.stringify({ id: kind, name: text(def.name, "widget name") })));
      widgets.set(kind, def);
    }
  };
  spaces.views = {
    register(def) {
      fn(def && def.render, "a view's render");
      if (def.action != null) fn(def.action, "a view's action");
      const id = text(def.id, "view id");
      answer(host.register("view", JSON.stringify({
        id, name: text(def.name, "view name"), icon: typeof def.icon === "string" ? def.icon : ""
      })));
      views.set(id, def);
    }
  };
  spaces.commands = {
    register(def) {
      fn(def && def.run, "a command's run");
      const id = text(def.id, "command id");
      answer(host.register("command", JSON.stringify({ id, name: text(def.name, "command name") })));
      commands.set(id, def);
    }
  };
  spaces.events = {
    on(name, handler) {
      text(name, "event name");
      fn(handler, "an event handler");
      const list = listeners.get(name) || [];
      list.push(handler);
      listeners.set(name, list);
      return () => {
        const i = list.indexOf(handler);
        if (i >= 0) list.splice(i, 1);
      };
    }
  };

  // One builder per kit node kind, named in camel case: `ui.textField(props)`
  // makes `{ "text-field": props }`. Containers also take their children
  // first, and `heading` and `text` their text.
  const containers = ["stack", "row", "columns", "card", "section", "form"];
  const camel = (kind) => kind.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
  const props = (value) => (value && typeof value === "object" && !Array.isArray(value) ? value : {});
  const ui = {};
  for (const kind of kinds) {
    if (containers.includes(kind)) {
      ui[camel(kind)] = (children, more) => Array.isArray(children)
        ? { [kind]: { ...props(more), children } }
        : { [kind]: { ...props(children) } };
    } else if (kind === "heading" || kind === "text") {
      ui[kind] = (value, more) => typeof value === "string"
        ? { [kind]: { ...props(more), text: value } }
        : { [kind]: { ...props(value) } };
    } else {
      ui[camel(kind)] = (value) => ({ [kind]: { ...props(value) } });
    }
  }
  spaces.ui = ui;

  for (const space of Object.values(spaces)) Object.freeze(space);
  const api = Object.freeze({
    apiVersion: about.apiVersion,
    app: Object.freeze({ version: about.appVersion }),
    manifest: Object.freeze(about.manifest),
    ...spaces
  });

  const handle = (kind, m) => {
    switch (kind) {
      case "widget": {
        const widget = widgets.get(m.id);
        if (!widget) throw new Error(`no widget "${m.id}"`);
        return widget.render(m.ctx);
      }
      case "widget-action": {
        const widget = widgets.get(m.id);
        if (widget && widget.action) return widget.action(m.name, m.data, m.ctx);
        const command = commands.get(m.name);
        if (!command) throw new Error(`no command "${m.name}"`);
        return command.run();
      }
      case "view": {
        const view = views.get(m.id);
        if (!view) throw new Error(`no view "${m.id}"`);
        return view.render(m.ctx);
      }
      case "action": {
        const view = views.get(m.id);
        if (!view || !view.action) throw new Error(`the view "${m.id}" takes no actions`);
        return view.action(m.name, m.data, m.ctx);
      }
      case "command": {
        const command = commands.get(m.id);
        if (!command) throw new Error(`no command "${m.id}"`);
        return command.run();
      }
      case "event": {
        const problems = [];
        for (const handler of listeners.get(m.name) || []) {
          try { handler(m.data); } catch (e) { problems.push(String((e && e.message) || e)); }
        }
        if (problems.length) throw new Error(problems.join("; "));
        return null;
      }
    }
    throw new Error(`unknown request ${kind}`);
  };

  // Answers request `id` through `host.done` or `host.fail` once whatever
  // the extension returned has settled.
  const dispatch = (id, kind, json) => {
    Promise.resolve()
      .then(() => handle(kind, JSON.parse(json)))
      .then((value) => {
        let out;
        try {
          out = JSON.stringify(value === undefined ? null : value);
        } catch (e) {
          host.fail(id, `the answer is not JSON: ${String((e && e.message) || e)}`);
          return;
        }
        host.done(id, out === undefined ? "null" : out);
      }, (e) => host.fail(id, String((e && e.message) || e)));
  };

  return { api, dispatch };
})
