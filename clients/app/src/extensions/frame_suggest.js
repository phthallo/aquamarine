// The AI's suggested changes, drawn in the `ui.suggestions` slot of an
// extension's view. The app sends them as data once the view's HTML is in
// the frame, and hears back which ones are on the page. Each row is its own
// shadow root with the app's styles only, so the extension's CSS cannot
// reach into it, and its presses go straight to the app.
//
// Plain JavaScript with no imports: frame_host.ts sends this file's text
// into the frame ahead of frame.js.

// The app's values for these reach a shadow root by inheritance, which the
// extension's CSS could change on the way, so they are set on each row.
var ROW_TOKENS = [
  "--accent", "--accent-ink", "--accent-text", "--background", "--bg", "--btn-h", "--btn-h-sm", "--btn-pad", "--btn-pad-sm", "--btn-text", "--btn-text-sm", "--btn-weight",
  "--ease-out", "--check-size", "--focus", "--font", "--font-sans", "--ink", "--ink-2", "--ink-3", "--key", "--key-pressed", "--key-pressed-ink", "--line",
  "--input", "--line-strong", "--primary", "--radius", "--radius-key", "--radius-lg", "--radius-sm", "--state-hover", "--surface", "--t-state", "--text-base", "--text-md", "--text-scale", "--text-sm"
];

// The element of a node of app_parts.ts, also in the app itself. `pressed` gets
// the name of a button and the button; `focused` that of the one with the focus.
export function drawNode(doc, node, pressed, focused) {
  var made = doc.createElement(node.tag);
  if (node.cls) made.className = node.cls;
  if (node.text != null) made.textContent = node.text;
  for (var [name, value] of Object.entries(node.attrs || {})) made.setAttribute(name, value);
  if (node.svg) made.innerHTML = node.svg;
  if (node.press) {
    made.type = "button";
    made.dataset.part = node.press;
    made.addEventListener("click", (e) => {
      e.stopPropagation();
      if (made.getAttribute("aria-disabled") === "true") return;
      if (node.menu) { made.focus(); made.setAttribute("aria-expanded", "true"); }
      pressed(node.press, made);
    });
    // A menu that closes gives its button the focus back.
    made.addEventListener("focus", () => { if (node.menu) made.setAttribute("aria-expanded", "false"); focused?.(node.press); });
    made.addEventListener("blur", () => focused?.(null));
  }
  for (var kid of node.kids || []) made.append(drawNode(doc, kid, pressed, focused));
  return made;
}

// `own`: the frame has its own document (not a test's). `show` scrolls the
// page to an element.
export function suggestionRows(root, port, own, show) {
  var doc = root.ownerDocument;
  var sheets = [];
  // The last message, and what it put on the page.
  var last = null;
  var added = [];
  var covered = [];
  var lines = [];
  var rows = [];
  var tabs = [];
  var firstButton = null;
  var drawnAs = "";
  // A press the app has not answered yet, and where focus goes after it.
  var deciding = false;
  var goal = null;
  // The button that has focus, and the one to give it back to once its row
  // is drawn again.
  var focused = null;
  var held = null;
  var reported = "";

  var el = (tag, cls, text) => {
    var node = doc.createElement(tag);
    if (cls) node.className = cls;
    if (text != null) node.textContent = text;
    return node;
  };

  function look(wrap) {
    if (!own) return;
    var data = doc.documentElement.dataset;
    for (var name of ["eink", "phone"]) if (data[name] != null) wrap.dataset[name] = data[name];
    var values = doc.defaultView.getComputedStyle(doc.documentElement);
    for (var token of ROW_TOKENS) wrap.style.setProperty(token, values.getPropertyValue(token));
  }

  function box(tag, cls, display) {
    var host = el(tag);
    host.dataset.suggested = "";
    if (own) {
      host.style.setProperty("all", "initial", "important");
      host.style.setProperty("display", display, "important");
    }
    var shadow = host.attachShadow({ mode: "open" });
    if (own) shadow.adoptedStyleSheets = sheets;
    var wrap = el("div", cls);
    look(wrap);
    shadow.append(wrap);
    added.push(host);
    return { host, wrap };
  }

  // The buttons that decide, on the rows and on the line above them.
  var decisions = () => added.flatMap((host) => (host.shadowRoot ? [...host.shadowRoot.querySelectorAll("[data-press]")] : []));

  function button(cls, label, ids, verb) {
    var b = el("button", cls, label);
    b.type = "button";
    b.dataset.press = `${ids.join(" ")}:${verb}`;
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      if (deciding) return;
      deciding = true;
      var at = rows.findIndex((r) => r.id === ids[0]);
      goal = { verb, id: ids.length === 1 ? ids[0] : null, next: rows[at + 1]?.id, before: rows[at - 1]?.id };
      for (var other of decisions()) other.setAttribute("aria-disabled", "true");
      port.post({ t: "decide", ids, verb });
    });
    b.addEventListener("focus", () => { focused = b.dataset.press; });
    b.addEventListener("blur", () => { focused = null; });
    return b;
  }

  // `alone`: no line above has the filled button.
  function drawRow(item, alone) {
    var li = el("li");
    li.dataset.suggested = "";
    if (own) {
      li.style.setProperty("all", "initial", "important");
      li.style.setProperty("display", "block", "important");
    }
    var { host, wrap } = box("div", "suggested", "block");
    wrap.dataset.mode = item.mode;
    wrap.tabIndex = -1;
    wrap.setAttribute("role", "group");
    wrap.setAttribute("aria-label", item.label);
    var head = el("p", "suggested-head");
    var gone = item.mode === "delete" || item.mode === "deleted";
    var struck = (cls, text) => {
      var s = el("s", cls);
      s.append(el("span", "sr-only", "Was "), text);
      return s;
    };
    // A part of the heading, after what it replaces.
    var say = (tag, cls, part) => {
      var now = el(gone ? "s" : tag, cls, part.text);
      if (part.title) now.title = part.title;
      if (part.was == null) { head.append(now); return; }
      var pair = el("span", "suggested-new");
      if (part.was) pair.append(struck("suggested-was", part.was));
      if (part.was && part.text) pair.append(" ");
      if (part.text) pair.append(now);
      head.append(pair);
    };
    say("strong", "suggested-kind", item.kind);
    for (var part of item.meta) say("span", "suggested-muted", part);
    if (item.tag) head.append(el("span", "suggested-muted", item.tag));
    wrap.append(head);
    if (item.text.was) wrap.append(struck("suggested-was suggested-block", item.text.was));
    if (item.text.text) wrap.append(el(gone ? "s" : "p", "suggested-text suggested-block", item.text.text));
    if (item.linksWas) wrap.append(struck("suggested-was suggested-block", `Linked: ${item.linksWas}`));
    if (item.links.length) {
      var linked = el("p", "suggested-note", "Linked: ");
      item.links.forEach((link, i) => {
        if (i) linked.append(", ");
        var chip = el("button", link.gone ? "ext-ref unavailable" : "ext-ref");
        chip.type = "button";
        // Drawn by the app, not by the extension.
        if (link.svg) { var icon = el("span", "ext-icon"); icon.innerHTML = link.svg; chip.append(icon); }
        chip.append(link.text);
        chip.addEventListener("click", (e) => { e.stopPropagation(); port.post({ t: "ref", ref: link.ref }); });
        linked.append(chip);
      });
      wrap.append(linked);
    }
    if (item.note) wrap.append(el("p", "suggested-note", item.note));
    var actions = el("div", "suggested-actions");
    if (item.accept) actions.append(button(alone ? "btn-primary small" : "btn small", item.accept, [item.id], "apply"), button("btn-quiet small", "Dismiss", [item.id], "reject"));
    else actions.append(button("btn-quiet small", "Undo", [item.id], "undo"));
    wrap.append(actions);
    li.append(host);
    added.push(li);
    li.dataset.entryDate = item.date;
    return { id: item.id, li, wrap, open: !!item.accept };
  }

  // Groups sort as planned ones first, then years from the newest, then the
  // entries with no date.
  var rank = (group) => (group === "upcoming" ? "~" : group === "undated" ? "" : group);

  function groupFor(slot, item) {
    var groups = [...slot.querySelectorAll("[data-group]")];
    if (!groups.length) return null;
    var found = groups.find((g) => g.dataset.group === item.group);
    if (found) return found;
    var like = groups[0];
    // The whole section, because its heading can be inside a heading row.
    var made = like.cloneNode(true);
    for (var node of [made, ...made.querySelectorAll("[id]")]) node.removeAttribute("id");
    made.dataset.group = item.group;
    var heading = made.querySelector("h1, h2, h3, h4, h5, h6");
    if (heading) heading.textContent = item.heading;
    var list = made.querySelector("ul, ol");
    if (list) list.replaceChildren();
    else made.append(el("ul"));
    var after = groups.find((g) => rank(g.dataset.group) < rank(item.group));
    if (after) after.before(made);
    else groups[groups.length - 1].after(made);
    added.push(made);
    return made;
  }

  function place(slot, item, row) {
    var entry = item.entry && [...slot.querySelectorAll("li[data-entry]")].find((e) => e.dataset.entry === item.entry);
    if (entry) {
      entry.before(row.li);
      if (!covered.some((c) => c.entry === entry)) {
        covered.push({ entry, was: entry.style.display });
        entry.style.setProperty("display", "none", "important");
      }
      return;
    }
    var group = groupFor(slot, item);
    var list = group ? group.querySelector("ul, ol") : slot.querySelector("li[data-entry-date]:not([data-suggested])")?.parentElement;
    if (!list) {
      list = slot.querySelector(":scope > ul[data-suggested]");
      if (!list) {
        list = el("ul");
        list.dataset.suggested = "";
        if (own) { list.style.setProperty("all", "initial", "important"); list.style.setProperty("display", "block", "important"); }
        slot.append(list);
        added.push(list);
      }
      list.append(row.li);
      return;
    }
    var later = group && item.group === "upcoming" ? (d) => d > item.date : (d) => d < item.date;
    var next = [...list.children].find((e) => e.dataset.entryDate != null && later(e.dataset.entryDate));
    if (next) next.before(row.li);
    else list.append(row.li);
  }

  // The lines between entries, without one along the edge of a tinted row.
  function divide() {
    var beside = (li, way) => {
      var at = li[way];
      while (at && covered.some((c) => c.entry === at)) at = at[way];
      return at;
    };
    for (var row of rows) {
      var before = beside(row.li, "previousElementSibling");
      if (before && !rows.some((r) => r.open && r.li === before)) row.wrap.dataset.follows = "";
      var after = row.open && beside(row.li, "nextElementSibling");
      if (after && !rows.some((r) => r.li === after)) {
        lines.push({ entry: after, was: after.style.borderTopColor });
        after.style.setProperty("border-top-color", "transparent", "important");
      }
    }
  }

  // A dot on the tab that shows the entries, with its count for a screen
  // reader. A tab that doesn't fit has it on the More menu and its item there.
  function drawTab(slot) {
    var [tab, item] = [...root.querySelectorAll("[data-go]")].filter((t) => t.dataset.go === slot.at);
    if (!tab) return;
    var more = tab.hidden && tab.closest(".tab-row")?.querySelector(".tab-more > summary");
    for (var on of more ? [more, item] : [tab]) {
      var { host, wrap } = box("span", "suggested-dot", "inline");
      wrap.append(el("span", "sr-only", `, ${slot.label}`));
      if (own) on.style.setProperty("position", "relative", "important");
      on.append(host);
    }
    for (var { id } of slot.items) tabs.push({ id, el: more || tab });
  }

  function clear() {
    for (var node of added) node.remove();
    for (var c of covered) c.entry.style.display = c.was;
    for (var l of lines) l.entry.style.borderTopColor = l.was;
    added = [];
    covered = [];
    lines = [];
    rows = [];
    tabs = [];
    firstButton = null;
  }

  function refocus() {
    var first = (id) => rows.find((r) => r.id === id)?.wrap.querySelector(".suggested-actions button");
    if (goal && !deciding) {
      var done = goal;
      goal = null;
      held = null;
      // After a press for all of them focus stays at the line above the list,
      // and the page where it was: any row can be far below.
      var target = (done.id && (first(done.id) || first(done.next) || first(done.before))) || firstButton || first((rows.find((r) => r.open) || rows[0])?.id);
      if (!target) {
        target = root.querySelector("[data-suggestions]");
        if (target) target.tabIndex = -1;
      }
      target?.focus({ preventScroll: !done.id });
      return;
    }
    var press = held;
    held = null;
    if (!press) return;
    for (var host of added) {
      var same = host.shadowRoot && [...host.shadowRoot.querySelectorAll("[data-press]")].find((b) => b.dataset.press === press);
      if (same) { same.focus({ preventScroll: true }); return; }
    }
  }

  // Before the rows are replaced: replacing one drops its focus.
  function hold() { held = held || focused; partHeld = partHeld || partPress; }

  var visible = (node) => {
    if (!own) return node.isConnected;
    if (typeof node.checkVisibility === "function" && !node.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    var r = node.getBoundingClientRect();
    return r.width > 0 && r.height > 0;
  };

  // Tells the app which suggestions the page shows, when that changed.
  function report(path) {
    if (!last || last.path !== path) return;
    var now = {
      t: "placed", n: last.n,
      rows: rows.filter((r) => visible(r.li)).map((r) => r.id),
      tabs: tabs.filter((t) => visible(t.el)).map((t) => t.id)
    };
    var text = JSON.stringify(now);
    if (text === reported) return;
    reported = text;
    port.post(now);
  }

  // Draws the last message again: `fresh` when the view's HTML was replaced
  // and took the rows with it.
  function draw(path, fresh) {
    if (!last) return;
    if (last.path !== path) { clear(); drawnAs = ""; return; }
    var as = JSON.stringify(last.slots);
    if (fresh || as !== drawnAs) {
      hold();
      clear();
      drawnAs = as;
      var slots = [...root.querySelectorAll("[data-suggestions]")];
      for (var s of last.slots) {
        var slot = slots[s.slot];
        if (!slot || !s.items.length) continue;
        if (s.at) { drawTab(s); continue; }
        for (var item of s.items) {
          var row = drawRow(item, s.ids.length === 1);
          rows.push(row);
          place(slot, item, row);
        }
        if (s.ids.length > 1) {
          var { host, wrap } = box("div", "suggested-bar", "block");
          var actions = el("span", "suggested-actions");
          var accept = button("btn-primary small", s.accept, s.ids, "apply");
          actions.append(accept, button("btn-quiet small", "Dismiss", s.ids, "reject"));
          wrap.append(el("span", "", s.label), actions);
          slot.prepend(host);
          firstButton = accept;
        }
      }
      // Rows in the order they are on the page, for focus after Dismiss.
      rows.sort((a, b) => (a.li.compareDocumentPosition(b.li) & 4 ? -1 : 1));
      divide();
      refocus();
    } else if (goal && !deciding) refocus();
    report(path);
  }

  // The parts of the page that the app draws whole (app_parts.ts): a tree of
  // elements for each `data-app-part`, whose presses go back by name.
  var parts = null;
  var partHosts = [];
  var partPress = null;
  var partHeld = null;

  var build = (node) => drawNode(doc, node, (press, from) => {
    // A menu opens in the app, which draws nothing here for it.
    if (!from.hasAttribute("aria-haspopup")) for (var other of partButtons()) other.setAttribute("aria-disabled", "true");
    var at = from.getBoundingClientRect();
    port.post({ t: "part", press, x: at.right, y: at.bottom });
  }, (press) => { partPress = press; });
  var partButtons = () => partHosts.flatMap((h) => [...h.host.shadowRoot.querySelectorAll("[data-part]")]);

  function drawParts(path, press) {
    var open = partHosts.some((h) => h.host.shadowRoot.querySelector("details[open]"));
    added = added.filter((a) => !partHosts.some((h) => h.host === a));
    for (var old of partHosts) old.host.remove();
    partHosts = [];
    if (!parts || parts.path !== path) return;
    [...root.querySelectorAll("[data-app-part]")].forEach((slot, i) => {
      var tree = parts.trees[i];
      slot.hidden = !tree;
      if (!tree) return;
      var made = box("div", "app-part", "block");
      made.wrap.append(...tree.map(build));
      if (open) for (var d of made.wrap.querySelectorAll("details")) d.open = true;
      slot.replaceChildren(made.host);
      partHosts.push(made);
    });
    // `focus`: where a press leaves the keyboard, first what is on the page.
    if (press == null) return;
    var names = partButtons();
    var next = [press, ...(parts.focus || [])].map((name) => names.find((b) => b.dataset.part === name)).find(Boolean) || names[0];
    next?.focus({ preventScroll: true });
  }

  return {
    draw(path, fresh) {
      var press = partHeld || partPress;
      partHeld = null;
      draw(path, fresh);
      if (fresh) drawParts(path, press);
    },
    hold,
    measure: report,
    message(m, path) {
      if (m.t === "suggested-rows") { last = m; draw(path, false); }
      else if (m.t === "parts") { var press = partPress ?? (m.take ? "" : null); parts = m; drawParts(path, press); }
      else if (m.t === "decided") {
        deciding = false;
        for (var b of decisions()) b.removeAttribute("aria-disabled");
        draw(path, false);
      } else if (m.t === "show-row") {
        var row = rows.find((r) => r.id === m.id);
        if (row) { row.wrap.focus({ preventScroll: true }); show(row.li); }
      }
    },
    // `next`: the app's sheets, without the extension's.
    style(next) {
      sheets = next;
      for (var host of added) if (host.shadowRoot) { host.shadowRoot.adoptedStyleSheets = sheets; look(host.shadowRoot.firstChild); }
    },
    look() { for (var host of added) if (host.shadowRoot) look(host.shadowRoot.firstChild); }
  };
}
