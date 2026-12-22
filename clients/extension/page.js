// Runs inside a page of a running task, in the extension's own world, after
// vendor/page-controller.js and rules.js. The Task tab calls `run` and holds
// the port; when the port closes, everything stops and the bar goes away.
// Failures are returned as values, because a thrown error does not reach the
// Task tab in every browser.
(() => {
  if (globalThis.AquamarinePage) return;
  const { domTree, treeToText, clickElement, inputTextElement, selectOptionElement } = globalThis.AquamarinePageController;
  const rules = globalThis.AquamarineRules;
  const { clean } = rules;
  const ext = globalThis.browser ?? globalThis.chrome;
  const PART = 12000;

  let port;
  let halted = "paused";
  let read;
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const fail = (error) => { throw Object.assign(new Error(error), { code: error }); };

  // The pointer, the outline and the bar

  const make = (name, props = {}, ...children) => {
    const el = Object.assign(document.createElement(name), props);
    el.append(...children);
    return el;
  };
  const STYLE = `
    :host { all: initial !important; position: fixed !important; inset: 0 !important; z-index: 2147483647 !important; pointer-events: none !important; }
    * { box-sizing: border-box; }
    [hidden] { display: none !important; }
    #outline { position: fixed; border: 2px solid #c4520f; border-radius: 6px; box-shadow: 0 0 0 1px #fff; }
    #pointer { position: fixed; left: 0; top: 0; width: 20px; height: 24px; filter: drop-shadow(0 0 1px #fff) drop-shadow(0 0 1px #fff); transition: transform 0.3s ease-out; }
    #pointer::before { content: ""; display: block; height: 100%; background: #c4520f; clip-path: polygon(0 0, 100% 62%, 52% 66%, 22% 100%); }
    #bar { position: fixed; left: 50%; bottom: 16px; transform: translateX(-50%); display: flex; align-items: center; gap: 8px; max-width: calc(100vw - 24px); padding: 6px 6px 6px 14px; border-radius: 12px; background: #f7f7f5; color: #1c1d20; box-shadow: 0 2px 12px rgb(0 0 0 / 0.28); font: 14px/1.4 ui-sans-serif, system-ui, sans-serif; pointer-events: auto; }
    #note { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; margin-right: 6px; }
    button { flex: none; font: inherit; font-weight: 500; min-height: 34px; padding: 0 12px; border: 1px solid #75787e; border-radius: 10px; background: #f7f7f5; color: inherit; cursor: pointer; }
    button:active { background: #e2e2de; }
    button:focus-visible { outline: 2px solid #1e3d6e; outline-offset: 2px; }
    @media (prefers-reduced-motion: reduce) { #pointer { transition: none; } }
    @media (prefers-color-scheme: dark) {
      #bar, button { background: #1c1e21; color: #ececea; }
      button { border-color: #8b8f97; }
      button:active { background: #2e3035; }
      button:focus-visible { outline-color: #ef9f6a; }
    }`;
  const host = make("div");
  const root = host.attachShadow({ mode: "closed" });
  root.append(
    make("style", { textContent: STYLE }),
    make("div", { id: "outline", hidden: true }),
    make("div", { id: "pointer", hidden: true }),
    make("div", { id: "bar", role: "region", ariaLabel: "Aquamarine" },
      make("span", { id: "note" }),
      make("button", { id: "pause", type: "button", textContent: "Pause" }),
      make("button", { id: "stop", type: "button", textContent: "Stop" }))
  );
  const part = (id) => root.getElementById(id);

  function draw() {
    if (!host.isConnected) document.documentElement.append(host);
    part("pause").hidden = halted === "paused";
  }
  function outline(el) {
    const box = part("outline");
    box.hidden = !el;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const { x, y } = globalThis.AquamarinePageController.topPoint(el, { x: rect.left, y: rect.top });
    Object.assign(box.style, { left: `${x - 4}px`, top: `${y - 4}px`, width: `${rect.width + 8}px`, height: `${rect.height + 8}px` });
  }

  for (const id of [ "pause", "stop" ]) {
    part(id).addEventListener("click", (event) => {
      if (!event.isTrusted) return;
      halted = id === "stop" ? "stopped" : "paused";
      draw();
      port?.postMessage({ type: id });
    });
  }
  for (const type of [ "pointerdown", "keydown" ]) {
    addEventListener(type, (event) => {
      if (event.isTrusted && event.target !== host) port?.postMessage({ type: "member" });
    }, true);
  }

  // Only the extension's own pages can open this port: a website and another
  // extension have no way to connect to a content script.
  ext.runtime.onConnect.addListener((opened) => {
    if (opened.name !== "aquamarine-task") return;
    port = opened;
    port.onMessage.addListener((message) => {
      if (message.type === "state") {
        halted = message.halted;
        part("note").textContent = message.halted === "paused" ? "Paused" : message.note;
        if (halted) outline(null);
        draw();
        port?.postMessage({ type: "ready" });
      }
    });
    port.onDisconnect.addListener(() => {
      if (port !== opened) return;
      port = undefined;
      halted = "stopped";
      host.remove();
    });
  });

  // Reading

  function describe(el) {
    const shown = [];
    const add = (name, value, limit = 200) => {
      const text = clean(value);
      if (text) shown.push(`${name}=${JSON.stringify(text.length > limit ? `${text.slice(0, limit)}…` : text)}`);
    };
    const tag = el.tagName.toLowerCase();
    const isField = [ "input", "select", "textarea" ].includes(tag);
    if (tag === "input" || (tag === "button" && el.type !== "submit")) add("type", el.type);
    add("role", el.getAttribute("role"));
    const label = rules.label(el);
    if (isField || label !== clean(el.textContent).slice(0, 120)) add("label", label);
    if (rules.isSecret(el)) {
      shown.push("value=(hidden)");
    } else if (tag === "select") {
      add("chosen", [ ...el.selectedOptions ].map((option) => option.text).join(", "));
      shown.push(`options=${JSON.stringify([ ...el.options ].slice(0, 100).map((option) => clean(option.text).slice(0, 80)))}`);
    } else if (el.type === "checkbox" || el.type === "radio") {
      shown.push(el.checked ? "checked" : "unchecked");
    } else if (isField && ![ "submit", "button", "reset", "image", "file" ].includes(el.type)) {
      add("value", el.value, 1000);
    }
    for (const name of [ "aria-expanded", "aria-checked", "aria-selected", "aria-pressed" ]) add(name.slice(5), el.getAttribute(name));
    if (tag === "a" && /^https?:$/.test(el.protocol)) add("href", el.origin === location.origin ? el.href.slice(el.origin.length) : el.href, 500);
    return shown.join(" ");
  }

  function readPage(id, whole) {
    // Marks the password fields now, before a "show password" button changes their type.
    document.querySelectorAll("input[type=password]").forEach(rules.keepSecret);
    const tree = domTree({ viewportExpansion: whole ? -1 : 0 });
    const controls = new Map();
    for (const node of Object.values(tree.map)) {
      if (node.highlightIndex !== undefined) controls.set(node.highlightIndex, { el: node.ref, signature: rules.signature(node.ref) });
    }
    read = { id, controls, rest: treeToText(tree, describe), frames: tree.unreadFrames };
  }

  function takePart() {
    const { rest } = read;
    let end = rest.length;
    if (end > PART) {
      const line = rest.lastIndexOf("\n", PART);
      end = line > 0 ? line : PART;
    }
    read.rest = rest.slice(end).replace(/^\n/, "");
    return { read: read.id, url: location.href, title: document.title.slice(0, 300), text: rest.slice(0, end), more: read.rest !== "", unread_frames: [ ...new Set(read.frames.map((frame) => rules.siteOf(frame.src)).filter(Boolean)) ], ...position() };
  }

  function position(area = document.scrollingElement ?? document.documentElement) {
    return { above: Math.round(area.scrollTop), below: Math.max(0, Math.round(area.scrollHeight - area.clientHeight - area.scrollTop)) };
  }

  function control({ read: id, element }) {
    if (!read || read.id !== id) fail("stale_read");
    return read.controls.get(element) ?? fail("no_such_element");
  }

  // Acting

  const forms = new WeakMap();
  let formCount = 0;
  function formId(el) {
    const form = el.form ?? el;
    if (!forms.has(form)) forms.set(form, formCount += 1);
    return forms.get(form);
  }

  const isText = (el) => el.isContentEditable || el.matches("textarea") || (el.matches("input") && ![ "checkbox", "radio", "button", "submit", "reset", "image", "file", "range", "color" ].includes(el.type));

  // What the control is now. The Task tab decides on this, and `act` compares it again.
  function facts(known, action) {
    const { el, signature } = known;
    if (!el.isConnected || rules.signature(el) !== signature) return { error: "element_changed" };
    if (action !== "click") {
      if (rules.isSecret(el)) return { error: "secret_field" };
      if (action === "fill" ? !isText(el) : !el.matches("select")) return { error: "not_a_field" };
    }
    const kind = rules.classify(el, action);
    const found = { kind };
    if (kind === "pay") {
      if (rules.wantsCard(document) || rules.wantsCard(el.ownerDocument)) return { error: "payment_not_saved" };
      found.total = rules.total(el);
      if (!found.total) return { error: "total_not_found" };
    }
    return found;
  }

  function inspect(args) {
    const known = control(args);
    const found = facts(known, args.action);
    // With paying set to Never, the member's choice is the answer, whatever the page shows.
    if (found.error && found.error.match(/^(payment_not_saved|total_not_found)$/)) return { value: { kind: "pay", problem: found.error, label: rules.label(known.el) } };
    if (found.error) fail(found.error);
    const at = rules.controlOf(known.el);
    const link = args.action === "click" && at.matches("a[href]") && /^https?:$/.test(at.protocol) && !/^#/.test(at.getAttribute("href")) ? at.href : "";
    return { value: {
      ...found,
      label: rules.label(known.el),
      group: formId(known.el),
      goes: link || (args.action === "click" && rules.submits(at) ? rules.target(at) : ""),
      newTab: Boolean(link) && at.target !== "" && ![ "_self", "_top", "_parent" ].includes(at.target)
    } };
  }

  function hooks(check) {
    return {
      check: (target) => halted || check(target),
      acting: () => port?.postMessage({ type: "acting" }),
      move({ x, y }) {
        draw();
        const pointer = part("pointer");
        pointer.hidden = false;
        pointer.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px)`;
      },
      unhide(test) {
        part("bar").style.pointerEvents = "none";
        try { return test(); } finally { part("bar").style.pointerEvents = ""; }
      }
    };
  }

  // The first change that the page makes after an action, or false.
  function watch() {
    let changed = false;
    const observer = new MutationObserver((records) => { changed ||= records.some((record) => record.target !== document.documentElement); });
    observer.observe(document, { subtree: true, childList: true, attributes: true, characterData: true });
    return () => { observer.disconnect(); return changed; };
  }

  async function act(args) {
    const known = control(args);
    const { el } = known;
    const check = (target) => {
      const now = facts(known, args.action);
      if (now.error) return now.error;
      if (now.kind !== args.kind) return "element_changed";
      if (now.total !== args.total) return "total_changed";
      if (target && rules.controlOf(target) !== rules.controlOf(el)) return "element_covered";
      return null;
    };
    outline(el);
    const changed = watch();
    const run = hooks(check);
    let stop;
    if (args.action === "click") stop = await clickElement(el, run);
    else if (args.action === "fill") stop = await inputTextElement(el, args.text, run);
    else stop = await selectOptionElement(el, args.option, run);
    if (stop) {
      changed();
      outline(null);
      fail(stop);
    }
    await wait(500);
    const value = { changed: changed() };
    if (args.action === "fill") value.filled = clean(el.isContentEditable ? el.innerText : el.value) === clean(args.text);
    if (args.action === "choose") value.chosen = clean(el.selectedOptions[0]?.text) === clean(args.option);
    outline(el.isConnected ? el : null);
    return { value };
  }

  function scroll({ direction, ...args }) {
    let area = document.scrollingElement ?? document.documentElement;
    if (args.element !== undefined) {
      const known = control(args);
      if (!known.el.isConnected) fail("element_changed");
      for (let at = known.el; at; at = at.parentElement) {
        if (at.scrollHeight > at.clientHeight + 4 && /auto|scroll/.test(getComputedStyle(at).overflowY)) { area = at; break; }
      }
    }
    const before = area.scrollTop;
    area.scrollBy({ top: (direction === "up" ? -0.8 : 0.8) * (area.clientHeight || innerHeight), behavior: "instant" });
    return { value: { moved: area.scrollTop !== before, ...position(area) } };
  }

  // One timer and an observer: a hidden tab runs repeated timers once a minute.
  function waitFor({ seconds = 5, text }) {
    const wanted = clean(text).toLowerCase();
    const found = () => Boolean(wanted) && clean(document.body?.innerText).toLowerCase().includes(wanted);
    if (found()) return { value: { found: true } };
    return new Promise((resolve) => {
      const done = (value) => { observer.disconnect(); clearTimeout(timer); resolve(value); };
      const look = () => { if (halted) done({ error: halted }); else if (found()) done({ value: { found: true } }); };
      const observer = new MutationObserver(look);
      const timer = setTimeout(() => done(halted ? { error: halted } : { value: { found: !wanted } }), seconds * 1000);
      if (wanted) observer.observe(document, { subtree: true, childList: true, characterData: true });
    });
  }

  // Signing in. The Task tab passes the login only after the member allowed it,
  // and only to the origin it was saved for, which is checked again here.

  function signInState() {
    const form = rules.loginForm(window);
    const filled = Boolean(form.password) && (form.password.value !== "" || form.password.matches(":autofill"));
    return { value: { problem: form.problem ?? "", filled, password: [ ...document.querySelectorAll("input[type=password]") ].some(rules.visible) } };
  }

  async function signIn({ origin, username, password, filled }) {
    const form = rules.loginForm(window, origin);
    if (form.problem) return { error: "failed" };
    rules.keepSecret(form.password);
    // Checked before each event, because the page can move or swap a field in between.
    const on = (goal) => hooks((target) => {
      const now = rules.loginForm(window, origin);
      if (now.problem || now.password !== form.password || now.username !== form.username) return "element_changed";
      return target && rules.controlOf(target) !== goal ? "element_covered" : null;
    });
    // Without a method the browser would put the password in the address.
    if (!rules.clean(HTMLFormElement.prototype.getAttribute.call(form.password.form, "method"))) HTMLFormElement.prototype.setAttribute.call(form.password.form, "method", "post");
    if (!filled) {
      if (form.username && username) {
        const stop = await inputTextElement(form.username, username, on(form.username));
        if (stop) fail(stop);
      }
      const stop = await inputTextElement(form.password, password, on(form.password));
      if (stop) fail(stop);
    }
    if (form.submit) {
      const stop = await clickElement(form.submit, on(form.submit));
      if (stop) fail(stop);
    } else {
      const run = on(form.password);
      const stop = run.check();
      if (stop) fail(stop);
      run.acting();
      HTMLFormElement.prototype.requestSubmit.call(form.password.form);
    }
    await wait(1500);
    return signInState();
  }

  const commands = {
    read({ id, scope }) { readPage(id, scope === "page"); return { value: takePart() }; },
    more({ read: id }) { if (!read || read.id !== id) fail("stale_read"); return { value: takePart() }; },
    find({ id, text }) {
      readPage(id, true);
      const wanted = clean(text).toLowerCase();
      const lines = read.rest.split("\n").filter((line) => line.toLowerCase().includes(wanted));
      return { value: { read: id, url: location.href, lines: lines.slice(0, 20).map((line) => line.slice(0, 300)), more: lines.length > 20 } };
    },
    where() { return { value: { url: location.href, title: document.title.slice(0, 300) } }; },
    inspect, act, scroll, wait: waitFor, signInState, signIn
  };

  globalThis.AquamarinePage = {
    async run(site, name, args) {
      try {
        if (rules.siteOf(location.href) !== site) return { error: "site_refused" };
        if (halted) return { error: halted };
        return await commands[name](args);
      } catch (e) {
        return { error: typeof e.code === "string" ? e.code : "failed" };
      }
    }
  };
})();
