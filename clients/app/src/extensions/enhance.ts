// What the app adds to an extension's cleaned HTML: the parts of ui.chart,
// ui.notePicker, ui.tagPicker, ui.sortable, ui.overflowMenu and data-key
// shortcuts that need the page. Everything here is built with DOM calls, never from the
// extension's markup, so it never passes through the sanitizer.
import type { Store } from "../store";

const SVG = "http://www.w3.org/2000/svg";
const PAGE_ID = /^[\w-]+$/;
const SUGGESTIONS = 8;

// Charts -----------------------------------------------------------------------

type Point = [label: string, value: number, shown: string];

function readPoints(el: HTMLElement): Point[] {
  try {
    const raw = JSON.parse(el.dataset.points || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => Array.isArray(p) && Number.isFinite(Number(p[1]))).map((p) => [String(p[0]), Number(p[1]), String(p[2] ?? p[1])]);
  } catch {
    return [];
  }
}

function svg<K extends keyof SVGElementTagNameMap>(tag: K, attrs: Record<string, string | number>, parent?: Element) {
  const el = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  parent?.append(el);
  return el;
}

// A bar whose end away from the baseline is rounded by up to 4px.
function barPath(x: number, w: number, y0: number, y1: number) {
  const up = y1 < y0;
  const h = Math.abs(y0 - y1);
  const r = Math.min(4, w / 2, h);
  if (h < 0.5) return "";
  const top = up ? y1 : y0;
  const bottom = up ? y0 : y1;
  return up
    ? `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${bottom}Z`
    : `M${x},${top}V${bottom - r}Q${x},${bottom} ${x + r},${bottom}H${x + w - r}Q${x + w},${bottom} ${x + w},${bottom - r}V${top}Z`;
}

function niceMax(v: number) {
  if (v <= 0) return 0;
  const step = 10 ** Math.floor(Math.log10(v));
  return [1, 2, 2.5, 5, 10].map((m) => m * step).find((n) => n >= v)!;
}

function drawChart(fig: HTMLElement) {
  const type = fig.dataset.chart;
  const points = readPoints(fig);
  fig.querySelectorAll(":scope > svg, :scope > .ext-chart-tip").forEach((n) => n.remove());
  if (!points.length || (type !== "bar" && type !== "line" && type !== "spark")) return;
  const spark = type === "spark";
  const width = Math.max(fig.clientWidth || 0, spark ? 80 : 240);
  const height = spark ? 32 : 160;
  const pad = spark ? { l: 2, r: 4, t: 4, b: 4 } : { l: 40, r: 8, t: 8, b: 22 };
  const values = points.map((p) => p[1]);
  const lo = Math.min(0, ...values);
  const hi = spark ? Math.max(...values) : niceMax(Math.max(0, ...values));
  const min = spark ? Math.min(...values) : lo;
  const span = hi - min || 1;
  const plotW = width - pad.l - pad.r;
  const plotH = height - pad.t - pad.b;
  const y = (v: number) => pad.t + plotH - ((v - min) / span) * plotH;

  const root = svg("svg", { viewBox: `0 0 ${width} ${height}`, width, height, "aria-hidden": "true", class: `ext-chart-svg ${type}` });
  const tip = document.createElement("div");
  tip.className = "ext-chart-tip";
  tip.hidden = true;

  if (!spark) {
    // Baseline and top gridline only, with their values.
    for (const v of [lo, hi].filter((v, i, a) => a.indexOf(v) === i)) {
      svg("line", { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: v === 0 ? "axis" : "grid" }, root);
      const label = svg("text", { x: pad.l - 6, y: y(v), "text-anchor": "end", "dominant-baseline": "middle", class: "tick" }, root);
      label.textContent = Number.isInteger(v) ? String(v) : v.toFixed(1);
    }
  }

  const step = plotW / points.length;
  const xAt = (i: number) => (type === "bar" ? pad.l + step * i + step / 2 : pad.l + (points.length === 1 ? plotW / 2 : (plotW * i) / (points.length - 1)));
  const marks: SVGElement[] = [];

  if (type === "bar") {
    const w = Math.max(2, Math.min(32, step - 2, step * 0.7));
    points.forEach(([, v], i) => {
      const d = barPath(xAt(i) - w / 2, w, y(0), y(v));
      marks.push(svg("path", { d: d || `M${xAt(i) - w / 2},${y(0)}h${w}`, class: "mark" }, root));
    });
  } else {
    const line = points.map(([, v], i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    svg("path", { d: line, class: "line" }, root);
    if (spark) svg("circle", { cx: xAt(points.length - 1), cy: y(values[values.length - 1]), r: 2.5, class: "dot" }, root);
  }

  if (!spark) {
    // X labels: all of them when they fit, otherwise the first and last.
    const every = points.length * 48 <= plotW;
    points.forEach(([label], i) => {
      if (!every && i !== 0 && i !== points.length - 1) return;
      const anchor = every || type === "bar" ? "middle" : i === 0 ? "start" : "end";
      const t = svg("text", { x: xAt(i), y: height - 6, "text-anchor": anchor, class: "tick" }, root);
      t.textContent = label;
    });
  }

  // Hover: the nearest point, with a crosshair on line charts.
  const cross = type === "bar" ? null : svg("line", { y1: pad.t, y2: pad.t + plotH, class: "cross", visibility: "hidden" }, root);
  const dot = type === "bar" ? null : svg("circle", { r: 4, class: "hover-dot", visibility: "hidden" }, root);
  const hide = () => {
    tip.hidden = true;
    cross?.setAttribute("visibility", "hidden");
    dot?.setAttribute("visibility", "hidden");
    marks.forEach((m) => m.classList.remove("active"));
  };
  root.addEventListener("pointerleave", hide);
  root.addEventListener("pointermove", (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / (box.width || width)) * width;
    let i = type === "bar" ? Math.floor((px - pad.l) / step) : Math.round(((px - pad.l) / (plotW || 1)) * (points.length - 1));
    i = Math.max(0, Math.min(points.length - 1, i));
    const [label, v, shown] = points[i];
    marks.forEach((m, j) => m.classList.toggle("active", j === i));
    cross?.setAttribute("x1", String(xAt(i)));
    cross?.setAttribute("x2", String(xAt(i)));
    cross?.setAttribute("visibility", "visible");
    dot?.setAttribute("cx", String(xAt(i)));
    dot?.setAttribute("cy", String(y(v)));
    dot?.setAttribute("visibility", "visible");
    tip.textContent = spark ? shown : `${label}: ${shown}`;
    tip.hidden = false;
    const left = (xAt(i) / width) * (box.width || width);
    tip.style.left = `${Math.min(Math.max(left, 40), (box.width || width) - 40)}px`;
    tip.style.top = `${(y(v) / height) * (box.height || height)}px`;
  });

  fig.prepend(root);
  fig.append(tip);
  fig.dataset.drawn = "";
}

export function drawCharts(root: HTMLElement) {
  root.querySelectorAll<HTMLElement>("[data-chart]").forEach(drawChart);
}

// Watches each chart's width and draws it again when the pane resizes.
export function watchCharts(root: HTMLElement) {
  if (typeof ResizeObserver !== "function") return () => {};
  const widths = new WeakMap<Element, number>();
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const w = Math.round(entry.contentRect.width);
      if (widths.get(entry.target) === w) continue;
      widths.set(entry.target, w);
      drawChart(entry.target as HTMLElement);
    }
  });
  const observe = () => root.querySelectorAll("[data-chart]").forEach((el) => observer.observe(el));
  observe();
  return () => observer.disconnect();
}

// Overflow menus ---------------------------------------------------------------

// A ui.overflowMenu "More" list is a <details>: it closes after a pick, on
// Escape, and when focus leaves it.
export function enhanceMenus(root: HTMLElement) {
  root.querySelectorAll<HTMLDetailsElement>("details.ext-more").forEach((menu) => {
    const close = () => { menu.open = false; };
    menu.addEventListener("click", (e) => { if ((e.target as HTMLElement).closest(".ext-more-items button")) close(); });
    // WebKit does not focus a clicked button: without this the press blurs the
    // menu, the focusout below closes it, and the click lands on nothing.
    menu.querySelector(".ext-more-items")?.addEventListener("mousedown", (e) => e.preventDefault());
    menu.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !menu.open) return;
      e.stopPropagation();
      close();
      menu.querySelector("summary")?.focus();
    });
    menu.addEventListener("focusout", (e) => { if (!menu.contains(e.relatedTarget as Node | null)) close(); });
  });
}

// Note links -------------------------------------------------------------------

// The page a `data-note` element names, if it looks like a page id.
export function noteTarget(target: HTMLElement) {
  const el = target.closest<HTMLElement>("[data-note]");
  if (!el) return null;
  const id = el.dataset.note || "";
  return { el, id: PAGE_ID.test(id) ? id : null };
}

// Pickers ----------------------------------------------------------------------

function knownTags(store: Store) {
  const counts = new Map<string, number>();
  for (const page of store.pageList) for (const tag of page.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  for (const task of store.tasks.values()) for (const tag of task.tags || []) counts.set(tag, (counts.get(tag) || 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).map(([name]) => name);
}

let comboSeq = 0;

// A text box with a list of suggestions under it, driven by the keyboard
// (Up, Down, Enter, Escape) or the pointer. `choose` gets the picked option.
function combo(input: HTMLInputElement, suggest: (text: string) => { value: string; label: string }[], choose: (o: { value: string; label: string }) => void) {
  const list = document.createElement("ul");
  list.className = "ext-combo-list";
  list.setAttribute("role", "listbox");
  list.id = `ext-combo-${++comboSeq}`;
  list.hidden = true;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list.id);
  input.autocomplete = "off";
  let options: { value: string; label: string }[] = [];
  let active = -1;

  const paint = () => {
    list.replaceChildren(...options.map((o, i) => {
      const li = document.createElement("li");
      li.setAttribute("role", "option");
      li.id = `${list.id}-${i}`;
      li.textContent = o.label;
      li.setAttribute("aria-selected", String(i === active));
      li.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(i); });
      return li;
    }));
    list.hidden = !options.length;
    input.setAttribute("aria-expanded", String(!list.hidden));
    if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${active}`);
    else input.removeAttribute("aria-activedescendant");
  };
  const close = () => { options = []; active = -1; paint(); };
  const pick = (i: number) => { const o = options[i]; close(); if (o) choose(o); };

  input.addEventListener("input", () => { options = suggest(input.value).slice(0, SUGGESTIONS); active = options.length ? 0 : -1; paint(); });
  input.addEventListener("focus", () => { if (!input.value) { options = suggest("").slice(0, SUGGESTIONS); active = -1; paint(); } });
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      if (!options.length) options = suggest(input.value).slice(0, SUGGESTIONS);
      if (!options.length) return;
      e.preventDefault();
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      paint();
    } else if (e.key === "Enter" && !list.hidden && active >= 0) {
      e.preventDefault();
      pick(active);
    } else if (e.key === "Escape" && !list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      close();
    }
  });
  return list;
}

function notePicker(input: HTMLInputElement, store: Store) {
  const name = input.name;
  const hidden = document.createElement("input");
  hidden.type = "hidden";
  hidden.name = name;
  const start = input.value;
  hidden.value = PAGE_ID.test(start) ? start : "";
  const visible = input.cloneNode() as HTMLInputElement;
  visible.removeAttribute("name");
  visible.removeAttribute("data-picker");
  visible.required = false;
  visible.value = hidden.value ? store.pages.get(hidden.value)?.title || "Untitled" : "";
  if (input.required) visible.setAttribute("aria-required", "true");
  const wrap = document.createElement("div");
  wrap.className = "ext-combo";
  const list = combo(visible, (text) => {
    const needle = text.trim().toLowerCase();
    return store.pageList.filter((p) => !needle || (p.title || "").toLowerCase().includes(needle)).map((p) => ({ value: p.id, label: p.title || "Untitled" }));
  }, (o) => { hidden.value = o.value; visible.value = o.label; });
  // Typing over a chosen page clears it until another is picked.
  visible.addEventListener("input", () => { hidden.value = ""; });
  if (input.required) {
    visible.form?.addEventListener("submit", (e) => {
      if (hidden.value) return;
      e.preventDefault();
      e.stopImmediatePropagation();
      visible.setCustomValidity("Pick a page");
      visible.reportValidity();
    }, { capture: true });
    visible.addEventListener("input", () => visible.setCustomValidity(""));
  }
  wrap.append(visible, list, hidden);
  input.replaceWith(wrap);
}

function tagPicker(input: HTMLInputElement, store: Store) {
  const name = `${input.name}[]`;
  const tags = input.value.split(",").map((t) => t.trim()).filter(Boolean);
  const wrap = document.createElement("div");
  wrap.className = "ext-combo ext-tag-input";
  const chips = document.createElement("ul");
  chips.className = "ext-chips";
  const visible = input.cloneNode() as HTMLInputElement;
  visible.removeAttribute("name");
  visible.removeAttribute("data-picker");
  visible.value = "";
  const hiddens = document.createElement("div");
  hiddens.hidden = true;

  const paint = () => {
    chips.replaceChildren(...tags.map((tag, i) => {
      const li = document.createElement("li");
      li.className = "chip";
      li.textContent = tag;
      const remove = document.createElement("button");
      remove.type = "button";
      remove.className = "ext-chip-remove";
      remove.setAttribute("aria-label", `Remove ${tag}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => { tags.splice(i, 1); paint(); visible.focus(); });
      li.append(remove);
      return li;
    }));
    hiddens.replaceChildren(...tags.map((tag) => {
      const h = document.createElement("input");
      h.type = "hidden";
      h.name = name;
      h.value = tag;
      return h;
    }));
  };
  const add = (text: string) => {
    const tag = text.trim().replace(/^#/, "");
    if (tag && !tags.includes(tag)) tags.push(tag);
    visible.value = "";
    paint();
  };
  const list = combo(visible, (text) => {
    const needle = text.trim().replace(/^#/, "").toLowerCase();
    return knownTags(store).filter((t) => !tags.includes(t) && (!needle || t.toLowerCase().includes(needle))).map((t) => ({ value: t, label: t }));
  }, (o) => add(o.value));
  visible.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    if (e.key === "Enter" || e.key === ",") {
      if (!visible.value.trim()) return;
      e.preventDefault();
      add(visible.value);
    } else if (e.key === "Backspace" && !visible.value && tags.length) {
      tags.pop();
      paint();
    }
  });
  // Text left in the box when the form is sent counts as a tag.
  visible.form?.addEventListener("submit", () => { if (visible.value.trim()) add(visible.value); }, { capture: true });
  paint();
  wrap.append(chips, visible, list, hiddens);
  input.replaceWith(wrap);
}

export function enhancePickers(root: HTMLElement, store: Store) {
  root.querySelectorAll<HTMLInputElement>("input[data-picker]").forEach((input) => {
    if (!input.name) return;
    if (input.dataset.picker === "note") notePicker(input, store);
    else if (input.dataset.picker === "tags") tagPicker(input, store);
  });
}

// Reordering -------------------------------------------------------------------

const order = (list: HTMLElement) => [...list.children].map((li) => (li as HTMLElement).dataset.value || "");

// Lists marked data-reorder="<action>": drag an item by pointer (HTML5 drag
// does not reach the page reliably in WebKitGTK), or focus it and press
// Alt+Up or Alt+Down. `done` gets the action and the new order.
export function enhanceReorder(root: HTMLElement, done: (action: string, order: string[]) => void) {
  root.querySelectorAll<HTMLElement>("[data-reorder]").forEach((list) => {
    const action = list.dataset.reorder || "";
    const items = [...list.children] as HTMLElement[];
    for (const li of items) {
      li.tabIndex = 0;
      li.setAttribute("aria-roledescription", "sortable item");
    }
    list.setAttribute("aria-description", "Drag an item, or press Alt and an arrow key, to move it");

    list.addEventListener("keydown", (e) => {
      const li = (e.target as HTMLElement).closest("li");
      if (!li || li.parentElement !== list || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      const before = order(list).join("\n");
      if (e.key === "ArrowUp" && li.previousElementSibling) list.insertBefore(li, li.previousElementSibling);
      else if (e.key === "ArrowDown" && li.nextElementSibling) list.insertBefore(li.nextElementSibling, li);
      li.focus();
      if (order(list).join("\n") !== before) done(action, order(list));
    });

    list.addEventListener("pointerdown", (e) => {
      const li = (e.target as HTMLElement).closest("li");
      if (e.button !== 0 || !li || li.parentElement !== list || (e.target as HTMLElement).closest("button, input, select, textarea, a")) return;
      const before = order(list).join("\n");
      const startY = e.clientY;
      let moving = false;
      const move = (ev: PointerEvent) => {
        if (!moving && Math.abs(ev.clientY - startY) < 4) return;
        moving = true;
        li.classList.add("dragging");
        const over = (document.elementFromPoint(ev.clientX, ev.clientY) as HTMLElement | null)?.closest("li");
        if (!over || over === li || over.parentElement !== list) return;
        const box = over.getBoundingClientRect();
        list.insertBefore(li, ev.clientY < box.top + box.height / 2 ? over : over.nextElementSibling);
      };
      const up = () => {
        document.removeEventListener("pointermove", move);
        document.removeEventListener("pointerup", up);
        document.removeEventListener("pointercancel", up);
        li.classList.remove("dragging");
        if (moving && order(list).join("\n") !== before) done(action, order(list));
      };
      document.addEventListener("pointermove", move);
      document.addEventListener("pointerup", up);
      document.addEventListener("pointercancel", up);
    });
  });
}

// Shortcuts --------------------------------------------------------------------

function typing(target: EventTarget | null) {
  const el = target as HTMLElement | null;
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

// The element a bare key press should click: one marked data-key="<key>"
// in a view that is on screen, while nothing else has the keyboard.
export function shortcutTarget(root: HTMLElement, e: KeyboardEvent) {
  if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || typing(e.target)) return null;
  if (!root.isConnected || (typeof root.checkVisibility === "function" && !root.checkVisibility())) return null;
  if (document.querySelector("[role='dialog'], [role='alertdialog']")) return null;
  for (const el of root.querySelectorAll<HTMLElement>("[data-key]")) {
    if (el.dataset.key === e.key || (e.key.length === 1 && el.dataset.key === e.key.toLowerCase() && !e.shiftKey)) return el;
  }
  return null;
}
