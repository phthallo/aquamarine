// What runs inside an extension view's or widget's frame: a sandboxed
// iframe with an opaque origin, so nothing in it can reach the app's
// window, storage or native commands. The app sends HTML it already
// cleaned and the look to apply; this script draws charts, menus, pickers
// and sortable lists, and reports clicks, form sends and key presses back
// as messages. Everything it adds is built with DOM calls, never from the
// extension's markup.
//
// Plain JavaScript with no imports: frame_host.ts sends this file's text
// into the frame, the way sandbox.ts sends guest.js into the worker.

import { problemOf } from "./field_problem.js";
import { axisEnds } from "./chart_scale.js";
import { cutHeight, fitRows, rowsUnder } from "../ui/cut_rows.js";
import { cutLabel, tabForKey, watchTabs } from "../ui/tab_row.js";
import { focusAddedRow, focusAfterRemove } from "../ui/repeat_rows.js";
import { suggestionRows } from "./frame_suggest.js";

var SVG = "http://www.w3.org/2000/svg";
var SUGGESTIONS = 8;

// Charts -----------------------------------------------------------------------

function readPoints(el) {
  try {
    var raw = JSON.parse(el.dataset.points || "[]");
    if (!Array.isArray(raw)) return [];
    return raw.filter((p) => Array.isArray(p) && Number.isFinite(Number(p[1]))).map((p) => [String(p[0]), Number(p[1]), String(p[2] ?? p[1])]);
  } catch {
    return [];
  }
}

function readAxis(el, count) {
  try {
    var raw = JSON.parse(el.dataset.axis || "null");
    return Array.isArray(raw) && raw.length === count ? raw.map((s) => String(s).slice(0, 12)) : null;
  } catch {
    return null;
  }
}

function svg(doc, tag, attrs, parent) {
  var el = doc.createElementNS(SVG, tag);
  for (var [k, v] of Object.entries(attrs)) el.setAttribute(k, String(v));
  if (parent) parent.append(el);
  return el;
}

// A bar whose end away from the baseline is rounded by up to 4px.
function barPath(x, w, y0, y1) {
  var up = y1 < y0;
  var h = Math.abs(y0 - y1);
  var r = Math.min(4, w / 2, h);
  if (h < 0.5) return "";
  var top = up ? y1 : y0;
  var bottom = up ? y0 : y1;
  return up
    ? `M${x},${bottom}V${top + r}Q${x},${top} ${x + r},${top}H${x + w - r}Q${x + w},${top} ${x + w},${top + r}V${bottom}Z`
    : `M${x},${top}V${bottom - r}Q${x},${bottom} ${x + r},${bottom}H${x + w - r}Q${x + w},${bottom} ${x + w},${bottom - r}V${top}Z`;
}

function drawChart(fig) {
  var doc = fig.ownerDocument;
  var type = fig.dataset.chart;
  var points = readPoints(fig);
  fig.querySelectorAll(":scope > svg, :scope > .ext-chart-tip").forEach((n) => n.remove());
  if (!points.length || (type !== "bar" && type !== "line" && type !== "spark")) return;
  var spark = type === "spark";
  var height = spark ? 32 : 160;
  var values = points.map((p) => p[1]);
  var ends = axisEnds(values);
  // The axis's values in the extension's `format` when ui.chart sent them.
  var ticks = readAxis(fig, ends.length) || ends.map((v) => (Number.isInteger(v) ? String(v) : v.toFixed(1)));

  // The labels go in first, so that their widths decide the layout. Until
  // the viewBox is set, one unit is one CSS pixel.
  var root = svg(doc, "svg", { "aria-hidden": "true", class: `ext-chart-svg ${type}` });
  fig.prepend(root);
  var texts = (list, attrs) => list.map((s) => {
    var t = svg(doc, "text", { class: "tick", ...attrs }, root);
    t.textContent = s;
    return t;
  });
  var widthOf = (t) => t.getBoundingClientRect().width;
  var tickTexts = spark ? [] : texts(ticks, { "text-anchor": "end", "dominant-baseline": "middle" });
  var labelTexts = spark ? [] : texts(points.map((p) => p[0]), { "text-anchor": "middle" });
  var labelWidths = labelTexts.map(widthOf);

  // At 11px text; larger text needs more height.
  var zoom = (parseFloat(tickTexts[0] && doc.defaultView.getComputedStyle(tickTexts[0]).fontSize) || 11) / 11;
  var pad = spark ? { l: 2, r: 4, t: 4, b: 4 } : { l: Math.max(40, 10 + Math.max(...tickTexts.map(widthOf))), r: 8, t: zoom * 8, b: zoom * 22 };
  // A narrower spark is drawn 80 wide and scaled down.
  var width = spark ? Math.max(fig.clientWidth, 80) : fig.clientWidth || 240;
  // Scaling would make the text too small to read, so a chart too narrow for
  // its axis values goes without them.
  if (!spark && width < pad.l + 56) {
    tickTexts.forEach((t) => t.remove());
    pad.l = pad.r = 4;
  }
  labelTexts.forEach((t, i) => {
    var chars = [...t.textContent];
    while (labelWidths[i] > width && chars.length > 1) {
      chars.length = Math.min(chars.length - 1, Math.max(1, Math.floor((chars.length * width) / labelWidths[i])));
      t.textContent = `${chars.join("").trimEnd()}…`;
      labelWidths[i] = widthOf(t);
    }
  });
  var lo = ends[0];
  var hi = spark ? Math.max(...values) : ends[ends.length - 1];
  var min = spark ? Math.min(...values) : lo;
  var span = hi - min || 1;
  var plotW = width - pad.l - pad.r;
  var plotH = height - pad.t - pad.b;
  var y = (v) => pad.t + plotH - ((v - min) / span) * plotH;

  for (var [k, v] of Object.entries({ viewBox: `0 0 ${width} ${height}`, width, height })) root.setAttribute(k, String(v));
  var tip = doc.createElement("div");
  tip.className = "ext-chart-tip";
  tip.hidden = true;

  if (!spark) {
    // Only the lowest and highest values get a line and a label. Zero between
    // them gets a line.
    var across = (v) => svg(doc, "line", { x1: pad.l, x2: width - pad.r, y1: y(v), y2: y(v), class: v === 0 ? "axis" : "grid" }, root);
    ends.forEach((v, i) => {
      across(v);
      tickTexts[i].setAttribute("x", String(pad.l - 6));
      tickTexts[i].setAttribute("y", String(y(v)));
    });
    if (lo < 0 && hi > 0) across(0);
  }

  var step = plotW / points.length;
  var xAt = (i) => (type === "bar" ? pad.l + step * i + step / 2 : pad.l + (points.length === 1 ? plotW / 2 : (plotW * i) / (points.length - 1)));
  var marks = [];

  if (type === "bar") {
    var w = Math.max(2, Math.min(32, step - 2, step * 0.7));
    points.forEach(([, v], i) => {
      var d = barPath(xAt(i) - w / 2, w, y(0), y(v));
      marks.push(svg(doc, "path", { d: d || `M${xAt(i) - w / 2},${y(0)}h${w}`, class: "mark" }, root));
    });
  } else {
    var line = points.map(([, v], i) => `${i ? "L" : "M"}${xAt(i).toFixed(1)},${y(v).toFixed(1)}`).join("");
    svg(doc, "path", { d: line, class: "line" }, root);
    // A line through one point has no length, so nothing of it shows.
    if (spark || points.length === 1) svg(doc, "circle", { cx: xAt(points.length - 1), cy: y(values[values.length - 1]), r: spark ? 2.5 : 4, class: "dot" }, root);
  }

  if (!spark) {
    // X labels: every one that fits, otherwise every second or third and so
    // on, counted back from the last so that the newest stays.
    var last = points.length - 1;
    var middles = labelWidths.map((w, i) => Math.min(Math.max(xAt(i), w / 2), width - w / 2));
    var fits = (n) => {
      for (var i = last; i >= n; i -= n) if (middles[i] - middles[i - n] < (labelWidths[i] + labelWidths[i - n]) / 2 + 6) return false;
      return true;
    };
    var nth = 1;
    while (!fits(nth)) nth++;
    labelTexts.forEach((t, i) => {
      if ((last - i) % nth) return t.remove();
      t.setAttribute("x", String(middles[i]));
      t.setAttribute("y", String(height - 6));
    });
  }

  // Hover, or a tap on a touch screen: the nearest point, with a crosshair
  // on line charts. A finger leaves as it lifts, so a tap's tip stays.
  var cross = type === "bar" ? null : svg(doc, "line", { y1: pad.t, y2: pad.t + plotH, class: "cross", visibility: "hidden" }, root);
  var dot = type === "bar" ? null : svg(doc, "circle", { r: 4, class: "hover-dot", visibility: "hidden" }, root);
  root.addEventListener("pointerleave", (e) => {
    if (e.pointerType === "touch") return;
    tip.hidden = true;
    cross?.setAttribute("visibility", "hidden");
    dot?.setAttribute("visibility", "hidden");
    marks.forEach((m) => m.classList.remove("active"));
  });
  var point = (e) => {
    var box = root.getBoundingClientRect();
    var px = ((e.clientX - box.left) / (box.width || width)) * width;
    var i = type === "bar" ? Math.floor((px - pad.l) / step) : Math.round(((px - pad.l) / (plotW || 1)) * (points.length - 1));
    i = Math.max(0, Math.min(points.length - 1, i));
    var [label, v, shown] = points[i];
    marks.forEach((m, j) => m.classList.toggle("active", j === i));
    cross?.setAttribute("x1", String(xAt(i)));
    cross?.setAttribute("x2", String(xAt(i)));
    cross?.setAttribute("visibility", "visible");
    dot?.setAttribute("cx", String(xAt(i)));
    dot?.setAttribute("cy", String(y(v)));
    dot?.setAttribute("visibility", "visible");
    tip.textContent = spark ? shown : `${label}: ${shown}`;
    tip.hidden = false;
    var left = (xAt(i) / width) * (box.width || width);
    tip.style.left = `${Math.min(Math.max(left, 40), (box.width || width) - 40)}px`;
    tip.style.top = `${(y(v) / height) * (box.height || height)}px`;
  };
  root.addEventListener("pointermove", point);
  root.addEventListener("pointerdown", point);

  fig.append(tip);
  fig.dataset.drawn = "";
}

function drawCharts(root) {
  root.querySelectorAll("[data-chart]").forEach(drawChart);
}

// Draws each chart again when its width changes.
function watchCharts(root) {
  if (typeof ResizeObserver !== "function") return;
  var widths = new WeakMap();
  var observer = new ResizeObserver((entries) => {
    for (var entry of entries) {
      var w = Math.round(entry.contentRect.width);
      if (widths.get(entry.target) === w) continue;
      widths.set(entry.target, w);
      drawChart(entry.target);
    }
  });
  root.querySelectorAll("[data-chart]").forEach((el) => observer.observe(el));
  return observer;
}

// Overflow menus ---------------------------------------------------------------

// A ui.overflowMenu "More" list is a <details>: it closes after a pick, on
// Escape, and when focus leaves it. One that holds a form stays open while
// its fields and buttons are used.
function enhanceMenus(root) {
  root.querySelectorAll("details.ext-more").forEach((menu) => {
    var close = () => { menu.open = false; };
    menu.addEventListener("click", (e) => {
      if (!e.target.closest(".ext-more-items > button")) return;
      // Before it closes: the browser drops focus from a hidden item.
      if (menu.contains(menu.ownerDocument.activeElement)) menu.querySelector("summary").focus({ preventScroll: true });
      close();
    });
    // WebKit does not focus a clicked button: without this the press blurs the
    // menu, the focusout below closes it, and the click lands on nothing.
    menu.querySelector(".ext-more-items")?.addEventListener("mousedown", (e) => { if (!e.target.closest("input, textarea")) e.preventDefault(); });
    menu.addEventListener("keydown", (e) => {
      if (e.key !== "Escape" || !menu.open) return;
      e.stopPropagation();
      close();
      menu.querySelector("summary")?.focus();
    });
    menu.addEventListener("focusout", (e) => { if (!menu.contains(e.relatedTarget)) close(); });
  });
}

// Tabs -------------------------------------------------------------------------

// Keeps each ui.tabs row fitted, with the tabs that don't fit in its More
// menu, and names the panel after the chosen tab. `moved` runs when other tabs
// went into the menu. Returns what stops the rows.
function enhanceTabs(root, moved) {
  return [...root.querySelectorAll(".tab-row")].map((row) => {
    var tabs = [...row.querySelectorAll('[role="tab"]')];
    var chosen = tabs.find((t) => t.getAttribute("aria-selected") === "true");
    var panel = chosen && [...root.querySelectorAll("[id]")].find((el) => el.id === chosen.getAttribute("aria-controls"));
    if (panel) {
      chosen.id = `${panel.id}-tab`;
      panel.setAttribute("role", "tabpanel");
      // The styles for the top level of a view also apply inside a panel.
      panel.classList.add("ext-html");
      panel.setAttribute("aria-labelledby", chosen.id);
    }
    var inMenu = "";
    return watchTabs(row, (hidden) => {
      for (var tab of tabs) tab.title = cutLabel(tab);
      var now = hidden.map((t) => tabs.indexOf(t)).join();
      if (now === inMenu) return;
      inMenu = now;
      row.querySelector(".ext-more-items").replaceChildren(...hidden.map((t) => {
        var item = root.ownerDocument.createElement("button");
        item.type = "button";
        item.disabled = t.disabled;
        item.dataset.go = t.dataset.go;
        item.append(...[...t.children].map((c) => c.cloneNode(true)));
        return item;
      }));
      moved();
    });
  });
}

// Pickers ----------------------------------------------------------------------

var comboSeq = 0;

// A text box with a list of suggestions under it, driven by the keyboard
// (Up, Down, Enter, Escape) or the pointer. `suggest` answers a promise of
// options, so a later answer replaces an earlier one only if it is newer.
// The icon the app drew for a suggestion, as `svg` markup, or null.
function suggestionIcon(doc, o) {
  if (typeof o.svg !== "string") return null;
  var t = doc.createElement("template");
  t.innerHTML = o.svg;
  var svg = t.content.firstElementChild;
  if (!svg || svg.tagName.toLowerCase() !== "svg") return null;
  var span = doc.createElement("span");
  span.className = "ref-icon";
  span.append(svg);
  return span;
}

function combo(input, suggest, choose) {
  var doc = input.ownerDocument;
  var list = doc.createElement("ul");
  list.className = "ext-combo-list";
  list.setAttribute("role", "listbox");
  list.id = `ext-combo-${++comboSeq}`;
  list.hidden = true;
  input.setAttribute("role", "combobox");
  input.setAttribute("aria-autocomplete", "list");
  input.setAttribute("aria-expanded", "false");
  input.setAttribute("aria-controls", list.id);
  input.autocomplete = "off";
  var options = [];
  var active = -1;
  var asked = 0;

  var paint = () => {
    list.replaceChildren(...options.map((o, i) => {
      var li = doc.createElement("li");
      li.setAttribute("role", "option");
      li.id = `${list.id}-${i}`;
      li.textContent = o.label;
      var icon = suggestionIcon(doc, o);
      if (icon) li.prepend(icon);
      li.setAttribute("aria-selected", String(i === active));
      li.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(i); });
      return li;
    }));
    list.hidden = !options.length;
    input.setAttribute("aria-expanded", String(!list.hidden));
    if (active >= 0) input.setAttribute("aria-activedescendant", `${list.id}-${active}`);
    else input.removeAttribute("aria-activedescendant");
  };
  var close = () => { asked++; options = []; active = -1; paint(); };
  var pick = (i) => { var o = options[i]; close(); if (o) choose(o); };
  var ask = (text, first) => {
    var n = ++asked;
    return suggest(text).then((found) => {
      if (n !== asked) return;
      options = found.slice(0, SUGGESTIONS);
      active = first && options.length ? 0 : -1;
      paint();
    });
  };

  input.addEventListener("input", () => { ask(input.value, true); });
  input.addEventListener("focus", () => { if (!input.value) ask("", false); });
  input.addEventListener("blur", close);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (!options.length) { ask(input.value, e.key === "ArrowDown"); return; }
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

// Setting a field from script fires no input event, so the pickers send this
// one. The first paint sends it before `wrap` is in the page, which marks no form.
var picked = (wrap) => { wrap.dispatchEvent(new Event("ext-picked", { bubbles: true })); };

// `kind`: "note" offers notes, "folder" offers folders.
function notePicker(input, suggest, kind) {
  var doc = input.ownerDocument;
  var hidden = doc.createElement("input");
  hidden.type = "hidden";
  hidden.name = input.name;
  // The app checked the starting page id and put its title on the box.
  hidden.value = input.hasAttribute("data-label") ? input.value : "";
  var visible = input.cloneNode();
  visible.removeAttribute("name");
  visible.removeAttribute("data-picker");
  visible.removeAttribute("data-label");
  visible.required = false;
  visible.value = hidden.value ? input.dataset.label || "Untitled" : "";
  if (input.required) visible.setAttribute("aria-required", "true");
  var wrap = doc.createElement("div");
  wrap.className = "ext-combo";
  // showProblems puts the message under the field when the form is sent.
  var choose = (value) => {
    hidden.value = value;
    if (input.required) visible.setCustomValidity(value ? "" : kind === "folder" ? "Pick a folder" : "Pick a page");
  };
  choose(hidden.value);
  var list = combo(visible, (text) => suggest(kind, text, []), (o) => { choose(o.value); visible.value = o.label; if (input.required) clearProblem(visible); picked(wrap); });
  // Typing over a chosen page clears it until another is picked.
  visible.addEventListener("input", () => choose(""));
  wrap.append(visible, list, hidden);
  input.replaceWith(wrap);
}

// The whole box around the chips is the text box's target, not only the
// text box, which is shorter than a finger.
function focusOnTap(wrap, chips, visible) {
  wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target === chips) visible.focus(); });
}

function tagPicker(input, suggest) {
  var doc = input.ownerDocument;
  var name = `${input.name}[]`;
  var tags = input.value.split(",").map((t) => t.trim()).filter(Boolean);
  var colors = {};
  try { colors = JSON.parse(input.dataset.colors || "{}"); } catch { /* uncoloured chips */ }
  var wrap = doc.createElement("div");
  wrap.className = "ext-combo ext-tag-input";
  var chips = doc.createElement("ul");
  chips.className = "ext-chips";
  var visible = input.cloneNode();
  visible.removeAttribute("name");
  visible.removeAttribute("data-picker");
  visible.removeAttribute("data-colors");
  visible.value = "";
  var hiddens = doc.createElement("div");
  hiddens.hidden = true;

  var paint = () => {
    chips.replaceChildren(...tags.map((tag, i) => {
      var li = doc.createElement("li");
      var color = colors[tag.trim().toLowerCase().replace(/ /g, "-")];
      li.className = typeof color === "string" && /^[a-z]+$/.test(color) ? `chip tag tinted c-${color}` : "chip tag";
      li.textContent = tag;
      var remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "ext-chip-remove";
      remove.setAttribute("aria-label", `Remove ${tag}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => { tags.splice(i, 1); paint(); visible.focus(); });
      li.append(remove);
      return li;
    }));
    hiddens.replaceChildren(...tags.map((tag) => {
      var h = doc.createElement("input");
      h.type = "hidden";
      h.name = name;
      h.value = tag;
      return h;
    }));
    picked(wrap);
  };
  var add = (text) => {
    var tag = text.trim().replace(/^#/, "");
    if (tag && !tags.includes(tag)) tags.push(tag);
    visible.value = "";
    paint();
  };
  var list = combo(visible, (text) => suggest("tags", text.trim().replace(/^#/, ""), tags.slice()), (o) => add(o.value));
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
  input.form?.addEventListener("submit", () => { if (visible.value.trim()) add(visible.value); }, { capture: true });
  paint();
  wrap.append(chips, visible, list, hiddens);
  focusOnTap(wrap, chips, visible);
  input.replaceWith(wrap);
}

// Replaces `field` with chips for `chosen` ({ value, label }) and a box
// that offers `find(text, values)`; the form sends each value as `name`.
function chipChooser(field, name, label, chosen, find) {
  var doc = field.ownerDocument;
  var wrap = doc.createElement("div");
  wrap.className = "ext-combo ext-tag-input";
  var chips = doc.createElement("ul");
  chips.className = "ext-chips";
  var visible = doc.createElement("input");
  visible.type = "text";
  visible.placeholder = label;
  visible.setAttribute("aria-label", label);
  var hiddens = doc.createElement("div");
  hiddens.hidden = true;

  var paint = () => {
    chips.replaceChildren(...chosen.map((o, i) => {
      var li = doc.createElement("li");
      li.className = "chip";
      li.textContent = o.label;
      var icon = suggestionIcon(doc, o);
      if (icon) li.prepend(icon);
      var remove = doc.createElement("button");
      remove.type = "button";
      remove.className = "ext-chip-remove";
      remove.setAttribute("aria-label", `Remove ${o.label}`);
      remove.textContent = "×";
      remove.addEventListener("click", () => { chosen.splice(i, 1); paint(); visible.focus(); });
      li.append(remove);
      return li;
    }));
    hiddens.replaceChildren(...chosen.map((o) => {
      var h = doc.createElement("input");
      h.type = "hidden";
      h.name = name;
      h.value = o.value;
      return h;
    }));
    picked(wrap);
  };
  var list = combo(visible, (text) => find(text, chosen.map((o) => o.value)), (o) => {
    if (!chosen.some((c) => c.value === o.value)) chosen.push(o);
    visible.value = "";
    paint();
  });
  visible.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.key !== "Backspace" || visible.value || !chosen.length) return;
    chosen.pop();
    paint();
  });
  paint();
  wrap.append(chips, visible, list, hiddens);
  focusOnTap(wrap, chips, visible);
  field.replaceWith(wrap);
}

// A multiple select becomes chips that find its own options as you type.
function choicesPicker(select) {
  var all = [...select.options].map((o) => ({ value: o.value, label: o.textContent || o.value })).filter((o) => o.value);
  var chosen = all.filter((o) => [...select.selectedOptions].some((s) => s.value === o.value));
  var label = select.getAttribute("aria-label") || "Choose";
  chipChooser(select, select.name, label, chosen, (text, taken) => {
    var needle = text.trim().toLowerCase();
    return Promise.resolve(all.filter((o) => !taken.includes(o.value) && (!needle || o.label.toLowerCase().includes(needle))));
  });
}

// A single select becomes a button and a list drawn like the app's own
// menus. The select stays, hidden, so the form sends its value, its checks
// still run, and a `data-action` on it still fires on change.
var selectSeq = 0;
function selectButton(select) {
  var doc = select.ownerDocument;
  var wrap = doc.createElement("span");
  wrap.className = "ext-combo ext-select";
  var button = doc.createElement("button");
  button.type = "button";
  button.className = "ext-select-button";
  button.setAttribute("aria-haspopup", "listbox");
  button.setAttribute("aria-expanded", "false");
  var name = select.getAttribute("aria-label");
  if (name) button.setAttribute("aria-label", name);
  var text = doc.createElement("span");
  text.className = "ext-select-text";
  button.append(text);
  var list = doc.createElement("ul");
  list.className = "ext-combo-list ext-select-list";
  list.setAttribute("role", "listbox");
  list.id = `ext-select-${++selectSeq}`;
  list.hidden = true;
  button.setAttribute("aria-controls", list.id);
  var options = [...select.options];
  var active = -1;

  var paint = () => {
    var chosen = select.options[select.selectedIndex];
    text.textContent = chosen ? chosen.textContent : "";
    button.title = text.textContent;
    list.replaceChildren(...options.map((o, i) => {
      var li = doc.createElement("li");
      li.setAttribute("role", "option");
      li.id = `${list.id}-${i}`;
      li.textContent = o.textContent;
      li.setAttribute("aria-selected", String(i === active));
      if (o.selected) li.dataset.chosen = "";
      li.addEventListener("pointerdown", (e) => { e.preventDefault(); pick(i); });
      return li;
    }));
    button.setAttribute("aria-expanded", String(!list.hidden));
    if (!list.hidden && active >= 0) {
      button.setAttribute("aria-activedescendant", `${list.id}-${active}`);
      list.children[active]?.scrollIntoView?.({ block: "nearest" });
    } else button.removeAttribute("aria-activedescendant");
  };
  var open = () => { active = Math.max(0, select.selectedIndex); list.hidden = false; paint(); };
  var close = () => { list.hidden = true; active = -1; paint(); };
  var pick = (i) => {
    var changed = select.selectedIndex !== i;
    select.selectedIndex = i;
    close();
    button.focus();
    if (!changed) return;
    select.dispatchEvent(new Event("input", { bubbles: true }));
    select.dispatchEvent(new Event("change", { bubbles: true }));
  };
  button.addEventListener("click", () => { if (list.hidden) open(); else close(); });
  button.addEventListener("blur", () => { if (!list.hidden) close(); });
  button.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      if (list.hidden) { open(); return; }
      active = (active + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length;
      paint();
    } else if ((e.key === "Enter" || e.key === " ") && !list.hidden) {
      e.preventDefault();
      if (active >= 0) pick(active);
    } else if (e.key === "Escape" && !list.hidden) {
      e.preventDefault();
      e.stopPropagation();
      close();
    } else if (e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey && e.key !== " ") {
      // A letter moves to the next option that starts with it.
      var from = list.hidden ? select.selectedIndex : active;
      var at = options.findIndex((o, i) => i > from && o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      if (at < 0) at = options.findIndex((o) => o.textContent.trim().toLowerCase().startsWith(e.key.toLowerCase()));
      if (at < 0) return;
      if (list.hidden) pick(at); else { active = at; paint(); }
    }
  });
  select.hidden = true;
  select.tabIndex = -1;
  select.addEventListener("change", paint);
  select.before(wrap);
  wrap.append(button, list, select);
  paint();
}

// Links to records of any extension: the app suggests them and names the
// chosen ones in `data-chosen`; the form sends "<extension>/<id>" values.
function recordPicker(input, suggest) {
  var chosen = [];
  try { chosen = JSON.parse(input.dataset.chosen || "[]"); } catch { chosen = []; }
  chosen = (Array.isArray(chosen) ? chosen : []).filter((o) => o && typeof o.value === "string" && typeof o.label === "string");
  chipChooser(input, `${input.name}[]`, input.placeholder || "Link a record", chosen, (text, taken) => suggest("record", text, taken, input.dataset.kinds?.split(",")));
}

function enhancePickers(root, suggest) {
  root.querySelectorAll("input[data-picker]").forEach((input) => {
    if (!input.name) return;
    if (input.dataset.picker === "note" || input.dataset.picker === "folder") notePicker(input, suggest, input.dataset.picker);
    else if (input.dataset.picker === "tags") tagPicker(input, suggest);
    else if (input.dataset.picker === "records") recordPicker(input, suggest);
  });
  root.querySelectorAll("select[multiple][data-picker=choices]").forEach((select) => { if (select.name) choicesPicker(select); });
  root.querySelectorAll("select:not([multiple])").forEach(selectButton);
}

// Photos -----------------------------------------------------------------------

// A form sends at most 256 KB, so a chosen photo is drawn smaller until it
// fits, then sent as a JPEG data: URL in the hidden field beside it.
var PHOTO_SIDE = 1024;
var PHOTO_MAX = 200 * 1024;

function shrinkPhoto(file, doc) {
  return doc.defaultView.createImageBitmap(file).then((bitmap) => {
    var side = PHOTO_SIDE;
    var quality = 0.85;
    for (var i = 0; i < 6; i++) {
      var scale = Math.min(1, side / Math.max(bitmap.width, bitmap.height));
      var canvas = doc.createElement("canvas");
      canvas.width = Math.max(1, Math.round(bitmap.width * scale));
      canvas.height = Math.max(1, Math.round(bitmap.height * scale));
      canvas.getContext("2d").drawImage(bitmap, 0, 0, canvas.width, canvas.height);
      var url = canvas.toDataURL("image/jpeg", quality);
      if (url.length <= PHOTO_MAX) return url;
      side = Math.round(side * 0.75);
      quality = Math.max(0.6, quality - 0.1);
    }
    throw new Error("photo too large");
  });
}

// The chosen file as it is, for `ui.imageInput` with `original`. The app
// takes a form field this large only when it is such an image.
var ORIGINAL_MAX = 25 * 1024 * 1024;
function originalPhoto(file) {
  if (!/^image\/(png|jpeg|webp|gif)$/.test(file.type) || file.size > ORIGINAL_MAX) return Promise.reject(new Error("not a photo the app keeps"));
  return new Promise((resolve, reject) => {
    var reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function enhancePhotoInputs(root) {
  root.querySelectorAll("input[type=file][data-image-input]").forEach((input) => {
    var label = input.parentElement;
    var hidden = label && label.querySelector("input[type=hidden]");
    var caption = label && label.querySelector("span");
    if (!hidden || !caption) return;
    var doc = root.ownerDocument;
    input.addEventListener("change", () => {
      var file = input.files && input.files[0];
      if (!file) return;
      var read = input.hasAttribute("data-image-original") ? originalPhoto(file) : shrinkPhoto(file, doc);
      read.then((url) => {
        hidden.value = url;
        var preview = label.querySelector("img") || doc.createElement("img");
        preview.src = url;
        preview.alt = "";
        label.insertBefore(preview, label.firstChild);
      }, () => {
        hidden.value = "";
        caption.textContent = "That photo could not be read";
      });
    });
  });
}

// Reordering -------------------------------------------------------------------

var order = (list) => [...list.children].map((li) => li.dataset.value || "");

// Lists marked data-reorder="<action>": drag an item by pointer (HTML5 drag
// does not reach the page reliably in WebKitGTK), or focus it and press
// Alt+Up or Alt+Down. `done` gets the list and its new order.
function enhanceReorder(root, done) {
  var doc = root.ownerDocument;
  root.querySelectorAll("[data-reorder]").forEach((list) => {
    for (var li of list.children) {
      li.tabIndex = 0;
      li.setAttribute("aria-roledescription", "sortable item");
    }
    list.setAttribute("aria-description", "Drag an item, or press Alt and an arrow key, to move it");

    list.addEventListener("keydown", (e) => {
      var li = e.target.closest("li");
      if (!li || li.parentElement !== list || !e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
      e.preventDefault();
      var before = order(list).join("\n");
      if (e.key === "ArrowUp" && li.previousElementSibling) list.insertBefore(li, li.previousElementSibling);
      else if (e.key === "ArrowDown" && li.nextElementSibling) list.insertBefore(li.nextElementSibling, li);
      li.focus();
      if (order(list).join("\n") !== before) done(list, order(list));
    });

    list.addEventListener("pointerdown", (e) => {
      var li = e.target.closest("li");
      if (e.button !== 0 || !li || li.parentElement !== list || e.target.closest("button, input, select, textarea, a")) return;
      // A finger on the row scrolls the page; on the grip it moves the item.
      if (e.pointerType === "touch" && !e.target.closest(".ext-grip")) return;
      var before = order(list).join("\n");
      var startY = e.clientY;
      var moving = false;
      var move = (ev) => {
        if (!moving && Math.abs(ev.clientY - startY) < 4) return;
        moving = true;
        li.classList.add("dragging");
        var over = doc.elementFromPoint(ev.clientX, ev.clientY)?.closest("li");
        if (!over || over === li || over.parentElement !== list) return;
        var box = over.getBoundingClientRect();
        list.insertBefore(li, ev.clientY < box.top + box.height / 2 ? over : over.nextElementSibling);
      };
      var up = () => {
        doc.removeEventListener("pointermove", move);
        doc.removeEventListener("pointerup", up);
        doc.removeEventListener("pointercancel", up);
        li.classList.remove("dragging");
        if (moving && order(list).join("\n") !== before) done(list, order(list));
      };
      doc.addEventListener("pointermove", move);
      doc.addEventListener("pointerup", up);
      doc.addEventListener("pointercancel", up);
    });
  });
}

// Shortcuts --------------------------------------------------------------------

// What the app's menu offers for a record: Open when the row opens with a
// data-go or data-note button of its own, then its buttons and ⋯ items once
// each (a header's button and its menu copy share a label). "Ask about this"
// is left out: the app's menu has its own.
var MENU_ITEMS = 12;
function recordMenuItems(about) {
  var found = [];
  var open = about.matches("li") ? about.querySelector(":scope > :is([data-go], [data-note])") : null;
  if (open) found.push({ el: open, label: "Open", icon: "file", danger: false });
  var seen = new Set();
  about.querySelectorAll(".ext-overflow > button, .ext-more-items > button, .ext-context-items > button").forEach((b) => {
    var label = (b.getAttribute("aria-label") || b.textContent || "").replace(/\s+/g, " ").trim().slice(0, 80);
    if (!label || seen.has(label) || b.disabled || b.closest(".tab-more") || b.hasAttribute("data-ask") || !(b.dataset.action || b.dataset.go != null || b.dataset.command || b.dataset.export || b.dataset.url)) return;
    seen.add(label);
    found.push({ el: b, label, icon: b.querySelector(".ext-icon")?.dataset.icon || "", danger: b.classList.contains("ext-danger") || b.classList.contains("btn-danger") });
  });
  // Danger items last, as in the app's own menus.
  return [...found.filter((i) => !i.danger), ...found.filter((i) => i.danger)].slice(0, MENU_ITEMS);
}

// A field fixed after Save marked it loses the mark the frame added.
function clearProblem(el) {
  el.removeAttribute("aria-invalid");
  var holder = el.closest(".ext-field, fieldset") || el.parentElement;
  var message = holder?.querySelector(":scope > .ext-field-error[data-frame]");
  if (!message) return;
  message.remove();
  holder.classList.remove("invalid");
}

// Marks each field of `form` that fails its checks, with the reason under
// it, and focuses the first. Answers whether the form is fine to send.
function showProblems(form) {
  var doc = form.ownerDocument;
  form.querySelectorAll(".ext-field-error[data-frame]").forEach((m) => {
    m.closest(".ext-field")?.classList.remove("invalid");
    m.remove();
  });
  var first = null;
  for (var el of form.elements) {
    if (!el.willValidate || el.checkValidity()) continue;
    var holder = el.closest(".ext-field, fieldset") || el.parentElement;
    if (!holder || holder.querySelector(":scope > .ext-field-error")) { first = first || el; continue; }
    var message = doc.createElement("small");
    message.className = "ext-field-error";
    message.dataset.frame = "";
    message.setAttribute("role", "alert");
    message.textContent = problemOf(el);
    holder.classList.add("invalid");
    holder.append(message);
    el.setAttribute("aria-invalid", "true");
    first = first || el;
  }
  if (!first) return true;
  var target = first.hidden || first.type === "hidden" ? first.parentElement?.querySelector("button, input:not([type=hidden])") : first;
  (target || first).focus();
  (target || first).scrollIntoView?.({ block: "center" });
  return false;
}

function typing(el) {
  return !!el && (el.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName));
}

// What the space bar presses by itself while it has focus, as in view.tsx.
var SPACE_PRESSES = "button, summary, [role=button]";

// The element a bare key press should click: one marked data-key="<key>".
// The space bar is "Space": the app's cleaning trims a value that is a space.
function shortcutTarget(root, key, shift) {
  if (key === " ") key = "Space";
  for (var el of root.querySelectorAll("[data-key]")) {
    if (el.dataset.key === key || (key.length === 1 && el.dataset.key === key.toLowerCase() && !shift)) return el;
  }
  return null;
}

// Clicks a button, and puts the cursor in a field.
function press(el) {
  if (!typing(el)) return el?.click();
  el.focus();
  el.select?.();
}

// Events -----------------------------------------------------------------------

function fields(form, submitter) {
  var out = {};
  var doc = form.ownerDocument;
  var Button = doc.defaultView.HTMLButtonElement;
  for (var [key, value] of new doc.defaultView.FormData(form, submitter instanceof Button ? submitter : null)) {
    if (typeof value !== "string") continue;
    if (key.endsWith("[]")) (out[key.slice(0, -2)] ||= []).push(value);
    else out[key] = value;
  }
  return out;
}

// What the app asks before acting, when the element carries data-confirm.
function confirmOf(el) {
  var title = el.dataset.confirm;
  if (!title) return null;
  return {
    title,
    body: el.dataset.confirmBody || null,
    label: el.dataset.confirmLabel || null,
    danger: el.classList.contains("btn-danger") || !!el.querySelector(".btn-danger") || "confirmDanger" in el.dataset
  };
}

// Combinations that edit or select text, left to the frame.
var EDITING = /^([acvxyz]|arrow(left|right|up|down)|backspace|delete|home|end)$/i;

// Runs the frame: `root` holds the extension's HTML, `port` reaches the
// app, `keys` gets key presses. `own` is true in a real frame, where this
// script also styles the document and reports its height.
// Handwriting ------------------------------------------------------------------
// With Handwriting on, a view registered with `ink: true` gets "ink" from the
// app. The frame then reports where each element marked data-ink-key is and
// the strokes drawn over them, and draws the paths the app sends back; the
// app anchors and keeps the strokes (ink/box_session.ts). The extension's
// code, in its worker, never sees either. A pen writes except on a link,
// button or field; a mouse writes only with the app's pen or eraser tool;
// touch scrolls.

var INK_PASS = "a, button, input, textarea, select, label, summary, [data-go], [data-action], [contenteditable]";
var INK_BOXES = 500;
var ERASER_BUTTON = 32;

function frameInk(root, port, doc) {
  var on = false;
  var tool = null;
  var layer = null;
  var live = null;
  var stroke = null;
  var frame = 0;

  function make(tag, cls) {
    var el = doc.createElementNS(SVG, tag);
    if (cls) el.setAttribute("class", cls);
    return el;
  }
  // Styled through the object model, which the frame's policy allows.
  function ensureLayer() {
    if (layer) return;
    layer = make("svg", "ink-surface-layer");
    layer.setAttribute("aria-hidden", "true");
    // Fixed, as the boxes and strokes are in viewport pixels; a scroll
    // measures the boxes again and the app sends the paths moved.
    Object.assign(layer.style, { position: "fixed", left: "0", top: "0", width: "160px", height: "160px", overflow: "visible", pointerEvents: "none", zIndex: "10" });
    live = make("path", "ink-live");
    Object.assign(live.style, { fill: "none", stroke: "var(--ink)", strokeWidth: "2.5", strokeLinecap: "round", strokeLinejoin: "round" });
    layer.append(live);
    doc.body.append(layer);
  }

  function boxes() {
    frame = 0;
    if (!on) return;
    var out = [];
    for (var el of root.querySelectorAll("[data-ink-key]")) {
      if (out.length >= INK_BOXES) break;
      var r = el.getBoundingClientRect();
      if (!r.width || !r.height) continue;
      out.push({ key: el.dataset.inkKey, x: r.left, y: r.top, w: r.width, h: r.height, em: parseFloat(doc.defaultView.getComputedStyle(el).fontSize) || 16, text: (el.textContent || "").trim().slice(0, 64) });
    }
    port.post({ t: "ink-boxes", boxes: out });
  }
  var measure = () => { if (on && !frame) frame = requestAnimationFrame(boxes); };

  function paths(m) {
    ensureLayer();
    var kept = [];
    for (var p of Array.isArray(m.paths) ? m.paths : []) {
      var path = make("path", "ink-group");
      path.setAttribute("d", String(p.d || ""));
      path.style.fill = "var(--ink)";
      if (p.erasing) path.style.opacity = "0.25";
      kept.push(path);
    }
    var pending = make("path", "ink-group");
    pending.setAttribute("d", String(m.pending || ""));
    pending.style.fill = "var(--ink)";
    layer.replaceChildren(...kept, pending, live);
  }

  function point(e) { return [Math.round(e.clientX * 2) / 2, Math.round(e.clientY * 2) / 2, e.pointerType === "pen" ? e.pressure : -1]; }

  function down(e) {
    if (!on || stroke || e.pointerType === "touch" || !root.parentElement?.contains(e.target)) return;
    var pen = e.pointerType === "pen";
    if (!pen && (!tool || e.button !== 0)) return;
    var erase = pen ? (e.buttons & ERASER_BUTTON) !== 0 || tool === "eraser" : tool === "eraser";
    if (!erase && e.target.closest?.(INK_PASS)) return;
    e.preventDefault();
    e.stopPropagation();
    doc.documentElement.setPointerCapture?.(e.pointerId);
    stroke = { id: e.pointerId, pen, erase, points: point(e), sent: 0 };
    ensureLayer();
    if (erase) port.post({ t: "ink-erase", points: stroke.points.slice(0, 2) });
    else {
      port.post({ t: "ink-down" });
      live.setAttribute("d", `M${stroke.points[0]},${stroke.points[1]}`);
    }
  }

  function move(e) {
    if (!stroke || e.pointerId !== stroke.id) return;
    e.preventDefault();
    var added = [];
    for (var c of e.getCoalescedEvents?.() || [e]) added.push(...point(c));
    stroke.points.push(...added);
    if (stroke.erase) {
      var xy = [];
      for (var i = 0; i < added.length; i += 3) xy.push(added[i], added[i + 1]);
      port.post({ t: "ink-erase", points: xy });
      return;
    }
    var d = live.getAttribute("d") || "";
    for (var k = 0; k < added.length; k += 3) d += `L${added[k]},${added[k + 1]}`;
    live.setAttribute("d", d);
  }

  // A pen's cancelled stroke is kept, as the pen drew it; a mouse's is dropped.
  function up(e, cancelled) {
    if (!stroke || e.pointerId !== stroke.id) return;
    var done = stroke;
    stroke = null;
    doc.documentElement.releasePointerCapture?.(e.pointerId);
    live.setAttribute("d", "");
    if (done.erase) port.post({ t: "ink-erased" });
    else if (!cancelled || done.pen) port.post({ t: "ink-stroke", points: done.points, pen: done.pen });
  }

  // Listening starts the first time the app turns ink on.
  var attached = false;
  function attach() {
    attached = true;
    // A pen near the page keeps it from scrolling under the stroke.
    doc.addEventListener("pointerover", (e) => { if (on && e.pointerType === "pen") doc.documentElement.style.touchAction = "none"; }, true);
    doc.addEventListener("pointerleave", () => { doc.documentElement.style.touchAction = ""; }, true);
    doc.addEventListener("pointerdown", down, true);
    doc.addEventListener("pointermove", move, true);
    doc.addEventListener("pointerup", (e) => up(e, false), true);
    doc.addEventListener("pointercancel", (e) => up(e, true), true);
    doc.addEventListener("scroll", measure, true);
    if (typeof ResizeObserver === "function") new ResizeObserver(measure).observe(doc.body);
  }

  return {
    measure,
    message(m) {
      if (m.t === "ink") {
        on = m.on === true;
        if (on && !attached) attach();
        tool = m.tool === "pen" || m.tool === "eraser" ? m.tool : null;
        doc.documentElement.style.cursor = on && tool ? "crosshair" : "";
        if (!on) layer?.replaceChildren(live);
        measure();
      } else if (m.t === "ink-paths" && on) paths(m);
    }
  };
}

export function runFrame(root, port, keys, own) {
  var doc = root.ownerDocument;
  var ink = frameInk(root, port, doc);
  var asked = 0;
  var waiting = new Map();
  var observer = null;
  var suggest = (kind, text, exclude, kinds) => new Promise((resolve) => {
    var id = ++asked;
    waiting.set(id, resolve);
    port.post({ t: "suggest", id, kind, text, exclude, kinds });
  });
  // An e-ink display shows whole rows only in a widget, which scrolls in here,
  // and so does a part of it that scrolls by itself. "+N more" says how many
  // rows are under the last one, as in the app's own widgets. It is for the
  // eye: a screen reader has the rows.
  var pane = own && root.closest(".widget-body");
  var cut = new Map();
  var fit = () => {
    if (!pane) return;
    var eink = doc.documentElement.dataset.eink === "on";
    var scrolls = (el) => el.scrollHeight > el.clientHeight + 1 && /auto|scroll/.test(doc.defaultView.getComputedStyle(el).overflowY);
    var fitted = eink ? [pane, ...[...root.querySelectorAll("*")].filter(scrolls)] : [];
    for (var [el, label] of cut) if (!fitted.includes(el)) { el.style.clipPath = ""; label.remove(); cut.delete(el); }
    for (var area of fitted) {
      var more = cut.get(area);
      if (!more) {
        more = doc.createElement("span");
        more.className = "ext-rest";
        more.setAttribute("aria-hidden", "true");
        cut.set(area, more);
        doc.body.append(more);
      }
      var line = Math.ceil(parseFloat(doc.defaultView.getComputedStyle(more).lineHeight)) || 0;
      var hidden = cutHeight(area, line);
      var box = area.getBoundingClientRect();
      var bottom = box.top + area.clientTop + area.clientHeight;
      var n = hidden >= line ? rowsUnder(area, bottom - hidden) : 0;
      // Nothing to count, as in one long text: no line is kept free.
      if (hidden && !n) hidden = cutHeight(area);
      // Once: the observer below sees each change of a style in the view.
      fitRows(area, hidden);
      var text = n ? `+${n} more` : "";
      if (more.textContent !== text) more.textContent = text;
      Object.assign(more.style, { left: `${box.left + (parseFloat(doc.defaultView.getComputedStyle(area).paddingLeft) || 0)}px`, top: `${bottom - hidden}px` });
    }
  };
  var lastHeight = -1;
  var measure = () => {
    if (!own) return;
    fit();
    // The body, not the root: the root is never shorter than the frame, so
    // a view that got shorter would keep its old height.
    var px = Math.ceil(doc.body.scrollHeight);
    // An open menu can hang below the body, which doesn't count it: the
    // view is a size container.
    var layer = root.querySelector("details.ext-more[open] > .ext-more-items, .ext-combo-list:not([hidden])");
    if (layer) px = Math.max(px, Math.ceil(layer.getBoundingClientRect().bottom) + 8);
    if (px !== lastHeight) { lastHeight = px; port.post({ t: "height", px }); }
    suggested?.measure(shownPath);
  };

  var style = (look) => {
    if (!own) return;
    Object.assign(doc.documentElement.dataset, look.dataset);
    var Sheet = doc.defaultView.CSSStyleSheet;
    var made = (text) => { var s = new Sheet(); s.replaceSync(text); return s; };
    var sheets = look.sheets.map(made);
    doc.adoptedStyleSheets = sheets;
    // The app's sheet, then the theme's: never the extension's between them.
    suggested.style([sheets[0], made(look.rows), ...sheets.slice(look.own ? 2 : 1)]);
  };

  // The closest match within the view: the demo draws it in the app's own
  // page, where an element around it can match too.
  var inRoot = (el, selector) => {
    var found = el.closest(selector);
    return found && root.contains(found) ? found : null;
  };

  // A render that lands while the person is typing, such as one after a
  // sync, keeps the field they are in and what they typed.
  var fieldInUse = () => {
    var el = doc.activeElement;
    if (!el || !root.contains(el) || !el.name || !(el.tagName === "TEXTAREA" || (el.tagName === "INPUT" && /^(text|search|email|url|tel|number|)$/.test(el.type)))) return null;
    var form = el.form?.dataset.action ?? null;
    var same = [...root.querySelectorAll("[name]")].filter((f) => f.name === el.name && (f.form?.dataset.action ?? null) === form);
    return { el, tag: el.tagName, name: el.name, form, index: same.indexOf(el), value: el.value, edited: el.value !== el.defaultValue, start: el.selectionStart, end: el.selectionEnd };
  };
  var restore = (was, samePage) => {
    if (!was) return;
    var same = [...root.querySelectorAll("[name]")].filter((f) => f.name === was.name && (f.form?.dataset.action ?? null) === was.form);
    var el = same[was.index];
    if (!el || el.tagName !== was.tag) return;
    if (refreshing === was.el) refreshing = el.matches("[data-refresh]") ? el : null;
    if (samePage) putFocusBack(el, true);
    else el.focus();
    if (was.edited) {
      // A value set by script may not count as an edit for `change`, which
      // the browser fires before blur; send it here if it did not come.
      el.value = was.value;
      var changed = false;
      el.addEventListener("change", () => { changed = true; }, { once: true });
      el.addEventListener("blur", () => { if (!changed && el.value !== el.defaultValue) el.dispatchEvent(new Event("change", { bubbles: true })); }, { once: true });
    }
    try { if (was.start != null) el.setSelectionRange(was.start, was.end); } catch { /* number inputs have no selection */ }
  };

  // A render of the same page puts focus back on the button or menu that had
  // it. After "Show more" focus goes to the first new row, and after a
  // list's Clear to its search field, except on touch, where that would open
  // the keyboard. When the row is gone, the same control of the next row
  // takes focus, or of the row before when it was the last.
  var stops = () => [...root.querySelectorAll("button, summary, input:not([type=hidden]), textarea")].filter((el) => !el.closest(".ext-more-items"));
  // What a control does (`kind`) and the record it does it to (`id`).
  var controlOf = (el) => {
    if (el.matches("details.ext-more > summary")) return { kind: `menu:${el.getAttribute("aria-label")}`, id: record(el)?.dataset.record, action: "" };
    var s = el.matches(".ext-select-button") ? el.closest(".ext-select").querySelector("select") : el;
    if (!s.dataset.action && !s.dataset.refresh) return null;
    return { kind: JSON.stringify([s.dataset.action, s.name, s.form?.dataset.action]), id: s.dataset.value, action: s.dataset.action || "" };
  };
  var controlInUse = () => {
    var el = doc.activeElement;
    if (!el || el === root || !root.contains(el)) return null;
    // An item of a ⋯ menu stands for the menu, which closes when it is pressed.
    el = el.closest("details.ext-more")?.querySelector("summary") || el;
    var was = controlOf(el);
    var all = stops();
    return was && { ...was, at: all.indexOf(el), nth: all.filter((b) => controlOf(b)?.kind === was.kind).indexOf(el) };
  };
  var restoreControl = (was) => {
    var all = stops();
    var same = all.filter((b) => controlOf(b)?.kind === was.kind);
    var el = /^list:[^:]+:more$/.test(was.action) ? all[was.at] : same.find((b) => controlOf(b).id === was.id);
    if (!el && was.id) el = all.find((b) => controlOf(b)?.id === was.id) || same[Math.min(was.nth, same.length - 1)];
    if (!el && /^list:[^:]+:clear$/.test(was.action) && !doc.defaultView.matchMedia?.("(pointer: coarse)").matches) {
      el = [...root.querySelectorAll(".ext-search input")].find((i) => i.form?.dataset.action === was.action.replace(/clear$/, "search"));
    }
    var now = el && controlOf(el);
    // Nothing inside a closed details can take focus.
    putFocusBack(el?.closest("details:not([open])")?.querySelector("summary") || el, now?.kind === was.kind && now.id === was.id);
  };
  // The rows of the forms' lists (.ext-repeat), by the button that removes
  // each: its value says what it removes and which, such as "name_remove:0".
  var removeButtons = () => [...root.querySelectorAll(".ext-repeat button[name]")].filter((b) => /:\d+$/.test(b.value));
  var rowKind = (button) => button.value.replace(/\d+$/, "");
  var ofKind = (kind) => removeButtons().filter((b) => rowKind(b) === kind);
  // The rows there were when a button that adds or removes one was pressed.
  var rowsPressed = null;
  var pressRows = (button) => {
    var rows = removeButtons();
    var group = rows.includes(button) ? button.closest(".ext-repeat").parentElement : null;
    var adds = group && [...group.querySelectorAll("button[name]")].find((b) => !b.closest(".ext-repeat"));
    rowsPressed = {
      counts: rows.reduce((counts, b) => counts.set(rowKind(b), (counts.get(rowKind(b)) || 0) + 1), new Map()),
      removed: group && { kind: rowKind(button), at: ofKind(rowKind(button)).indexOf(button), add: adds?.value }
    };
  };
  var focusRows = ({ counts, removed }) => {
    if (removed) {
      var add = [...root.querySelectorAll("button[name]")].find((b) => b.value === removed.add);
      // Nothing inside a closed menu can take focus.
      focusAfterRemove(ofKind(removed.kind), removed.at, add?.closest("details:not([open])")?.querySelector("summary") || add);
      return;
    }
    var added = removeButtons().findLast((b) => ofKind(rowKind(b)).length > (counts.get(rowKind(b)) || 0));
    if (added) focusAddedRow(added.closest(".ext-repeat"));
  };
  // What stops the watchers of the page's ui.tabs rows.
  var tabRows = [];
  // The tab or the part of a More menu that has focus.
  var tabInUse = () => {
    var el = doc.activeElement;
    var row = root.contains(el) ? el.closest(".tab-row") : null;
    return row && { row, inMore: !!el.closest(".tab-more"), open: !!el.closest(".tab-more[open]"), go: el.dataset.go };
  };
  // The page a tab leads to has the same row: focus goes to its chosen tab.
  // A redraw of the page itself leaves focus in the More menu, still open.
  var focusTab = (was, samePage) => {
    var name = (row) => row.querySelector('[role="tablist"]').getAttribute("aria-label");
    var row = [...root.querySelectorAll(".tab-row")].find((r) => name(r) === name(was.row));
    var more = samePage && was.inMore && row?.querySelector(".tab-more:not([hidden])");
    if (more) more.open = was.open;
    var item = more && was.open && [...more.querySelectorAll("button")].find((b) => b.dataset.go === was.go);
    putFocusBack(item || (more ? more.querySelector("summary") : row?.querySelector('[aria-selected="true"]')), samePage);
  };
  // Outside the redrawn HTML, so a screen reader hears it change.
  var status = doc.createElement("div");
  status.className = "ext-sr";
  status.setAttribute("role", "status");
  root.before(status);

  // Forms marked data-guard (ui.formPage, ui.inlineForm): Ctrl+Enter saves,
  // and leaving a changed one asks first. Save is always enabled: a press
  // that finds a problem says so under the field.
  var changed = new WeakSet();
  var markChanged = (form) => {
    if (!form || !form.hasAttribute("data-guard") || changed.has(form)) return;
    changed.add(form);
    var before = told;
    report();
    if (told > before) tickTold = told;
  };
  var changedForms = () => [...root.querySelectorAll("form[data-guard]")].filter((f) => changed.has(f));
  var changedForm = () => changedForms()[0] || null;
  // Numbers what the app has to know before its next render. Each render carries
  // the last number that had reached the app; one sent before `tickTold` would
  // undo a tick, and one sent before `formTold` is no answer to the form sent.
  var told = 0;
  var tickTold = 0;
  var formTold = 0;
  // Sends an action under its own number, which the app's "idle" or "done"
  // for it carries back.
  var acts = 0;
  // A form was sent, or a control in it pressed, by the click whose render is
  // still held: that render is the answer, with what was sent and any errors.
  var answers = false;
  var act = (m) => {
    if (releasing !== null && (m.form || m.inside) && !m.quiet) answers = true;
    port.post({ t: "act", n: ++acts, told: ++told, ...m });
    // Older than the action, whose answer draws the page.
    if (held) dropHeld();
    return acts;
  };
  // For an action's `inside`: `el` is in the only form with changes. Left out
  // of the message when false.
  var inChanged = (el) => {
    var forms = changedForms();
    return (forms.length === 1 && forms[0].contains(el)) || undefined;
  };
  // The fields each guarded form last showed on this page before the person
  // changed any. A form sent back filled in or with errors counts as changed
  // only if they differ, so pressing Save on an untouched form does not make
  // leaving it ask.
  var firstFields = new Map();
  var guardKey = (form) => `${shownPath}\n${form.dataset.action ?? ""}`;
  // `fields` leaves out text in a picker's box and text that isn't a valid
  // number or date. Losing those needs the question too.
  var unsent = (form) => [...form.querySelectorAll("input, textarea")].filter((el) => !el.name || el.validity.badInput).map((el) => [el.value, el.validity.badInput]);
  var fieldsKey = (form) => JSON.stringify([fields(form, null), unsent(form)]);
  // A chosen photo can be 25 MB of text in its field, too much to compare on
  // each key press.
  var hasFile = (form) => [...form.querySelectorAll("input[type=file]")].some((el) => el.value);
  // The fields of `form` with the text `el` was drawn with, not what the
  // person has typed in it.
  var drawnKey = (form, el) => {
    if (!form.contains(el)) return fieldsKey(form);
    var { value, selectionStart, selectionEnd } = el;
    el.value = el.defaultValue;
    var key = fieldsKey(form);
    el.value = value;
    try { if (selectionStart != null) el.setSelectionRange(selectionStart, selectionEnd); } catch { /* number inputs have no selection */ }
    return key;
  };
  var sameAsFirst = (form) => !hasFile(form) && firstFields.get(guardKey(form)) === fieldsKey(form);
  // After each edit: a form put back as it was is no longer changed.
  var edited = (form) => {
    if (!form?.hasAttribute("data-guard") || !sameAsFirst(form)) { markChanged(form); return; }
    changed.delete(form);
    report();
  };

  // What a phone's Back has to see before it leaves the view: an open menu
  // or list of suggestions, which it closes first, and a changed form.
  var lastState = "";
  var layerOpen = () => !!root.querySelector("details.ext-more[open], .ext-combo-list:not([hidden])");
  // An element keeps being the active one after focus moves out of the frame.
  var inGuarded = () => doc.hasFocus() && root.contains(doc.activeElement) && !!doc.activeElement.closest("form[data-guard]");
  var report = () => {
    var open = layerOpen();
    var dirty = !!changedForm();
    var editing = inGuarded();
    var state = `${open}:${dirty}:${editing}`;
    if (state === lastState) return;
    lastState = state;
    port.post({ t: "state", open, dirty, editing, told: ++told });
    if (held && !open && !pointerDown && !composing) release();
  };
  root.addEventListener("focusin", report);
  // Once focus has reached the next field.
  root.addEventListener("focusout", () => setTimeout(report));
  var closeLayer = () => {
    var list = root.querySelector(".ext-combo-list:not([hidden])");
    if (list) { list.parentElement?.querySelector("input:not([type=hidden]), .ext-select-button")?.blur(); return; }
    var menu = root.querySelector("details.ext-more[open]");
    if (menu) { menu.open = false; menu.querySelector("summary")?.focus(); }
  };
  new doc.defaultView.MutationObserver(report).observe(root, { subtree: true, attributes: true, attributeFilter: ["open", "hidden"] });

  // ui.autosave fields save a second after typing stops and when they lose
  // focus, one at a time. A render ends a save; "idle" means it failed.
  var AUTOSAVE_MS = 1000;
  var SLOW_MS = 400;
  // A field marked data-refresh sends its whole form, with `op` set to the
  // attribute's value, once typing pauses, so the view can redraw what it
  // reads from the field. The render keeps the field and its caret.
  var REFRESH_MS = 300;
  var refreshTimer = null;
  // The field whose form waits to be sent.
  var refreshing = null;
  // True while an input method builds a word in a field. The form isn't sent
  // and `held`, the latest render of the page, waits, since either would
  // break the word. Android keyboards build every word this way, so there the
  // view follows the typing as it does without one.
  var composing = false;
  var held = null;
  var android = /Android/.test(doc.defaultView.navigator.userAgent);
  var cancelRefresh = () => { clearTimeout(refreshTimer); refreshing = null; };
  var sendRefresh = () => {
    var input = refreshing;
    cancelRefresh();
    if (!root.contains(input) || !input.form?.dataset.action) return;
    act({ action: input.form.dataset.action, data: { ...fields(input.form, null), op: input.dataset.refresh }, inside: inChanged(input) });
  };
  var refreshSoon = (input) => {
    if (!input.matches?.("[data-refresh]") || !input.form?.dataset.action) return;
    cancelRefresh();
    if (composing) return;
    refreshing = input;
    refreshTimer = setTimeout(sendRefresh, REFRESH_MS);
  };
  // Sends a list search that still waits, since the render that answers
  // another action would replace the field. It goes after that action: the
  // view keeps a search sent while it is busy, and drops anything else.
  var sendSearch = () => {
    if (/^list:[^:]+:search$/.test(refreshing?.form?.dataset.action)) sendRefresh();
  };
  var composed = (e) => {
    if (!composing) return;
    composing = false;
    refreshSoon(e.target);
    // After the browser's own handling of the event, which needs the field.
    setTimeout(() => {
      if (!held) return;
      // The held render has the field's old text, which only a field still in
      // use gets back. The view draws again to answer what is sent here.
      if (refreshing && refreshing !== doc.activeElement) { held = null; sendRefresh(); }
      else draw(held);
    }, 0);
  };
  // `held` also waits from pointerdown until the click: a button replaced in
  // between gets none. On touch the click can come some time after pointerup.
  var CLICK_MS = 300;
  var pointerDown = false;
  // What the pointer went down on, until its click.
  var downOn = null;
  // What the last press began on, until its click, and whether a render has
  // replaced it since. Such a click would land on what is there now.
  var began = null;
  var replaced = false;
  var releasing = null;
  // The app draws the page again once no form or action keeps it waiting.
  var dropHeld = () => { held = null; port.post({ t: "undrawn" }); };
  var release = () => {
    pointerDown = false;
    downOn = null;
    releasing = null;
    // The app has to know of a changed form before "undrawn".
    report();
    var answer = answers;
    answers = false;
    if (!held) return;
    if (answer) draw(held);
    // The render is older than what the click changed.
    else if (changedForm() || inGuarded()) dropHeld();
    // An open menu would close, so the render waits until it does (`report`).
    else if (!layerOpen()) draw(held);
  };
  var releaseIn = (ms) => {
    if (!pointerDown) return;
    clearTimeout(releasing);
    releasing = setTimeout(release, ms);
  };
  root.addEventListener("pointerdown", (e) => {
    if (e.button !== 0) return;
    clearTimeout(releasing);
    releasing = null;
    pointerDown = true;
    began = downOn = e.target;
    replaced = false;
  }, true);
  // `detail` is 0 for a click from the keyboard or a script.
  root.addEventListener("click", (e) => {
    if (replaced && e.detail) { e.preventDefault(); e.stopImmediatePropagation(); }
    began = null;
    replaced = false;
  }, true);
  root.addEventListener("pointercancel", () => { began = null; replaced = false; }, true);
  // A drag can end without a pointerup, so a move with no button down counts.
  // Later moves don't restart the wait.
  for (var type of ["pointerup", "pointermove"]) doc.addEventListener(type, (e) => { if (!e.buttons && releasing === null) releaseIn(CLICK_MS); }, true);
  // After the click's own handlers. A cancelled press has no click.
  for (var end of ["click", "pointercancel"]) doc.addEventListener(end, () => releaseIn(0), true);
  var timers = new Map();
  var queued = [];
  var inFlight = null;
  // The save last sent, kept after a render has ended `inFlight`.
  var lastSave = null;
  var autosaveField = (name) => [...root.querySelectorAll("[data-autosave]")].find((el) => el.name === name) || null;
  var saveState = (el) => el?.closest(".ext-autosave")?.querySelector(".ext-save-state") || null;
  function autosave(name, force) {
    clearTimeout(timers.get(name));
    timers.delete(name);
    var el = autosaveField(name);
    if (!el || (!force && el.value === el.defaultValue)) return;
    if (inFlight) { if (!queued.includes(name)) queued.push(name); return; }
    var n = act({ action: el.dataset.autosave, data: { [name]: el.value }, inside: inChanged(el), quiet: true });
    lastSave = { n, name, value: el.value };
    inFlight = { n, name, slow: setTimeout(() => { var s = saveState(autosaveField(name)); if (s) s.textContent = "Saving…"; }, SLOW_MS) };
  }
  // The action is done but its render waits, as a form here has unsaved
  // changes. The field then counts as drawn with the text that was saved.
  function autosaveKept(n) {
    if (!lastSave || lastSave.n !== n) return;
    var waits = inFlight?.n === n;
    var el = autosaveField(lastSave.name);
    if (el) {
      // A render during the save put the old text back.
      if (!waits && el.value === el.defaultValue) el.value = lastSave.value;
      el.defaultValue = lastSave.value;
      var state = saveState(el);
      if (state) state.textContent = "";
    }
    if (waits) autosaveDone(false);
  }
  function autosaveDone(failed) {
    if (!inFlight) return;
    clearTimeout(inFlight.slow);
    var name = inFlight.name;
    inFlight = null;
    var state = saveState(autosaveField(name));
    if (failed && state) {
      state.textContent = "Couldn't save. ";
      var retry = doc.createElement("button");
      retry.type = "button";
      retry.className = "btn-quiet small";
      retry.dataset.autosaveRetry = name;
      retry.textContent = "Retry";
      state.append(retry);
    }
    var next = queued.shift();
    if (next) autosave(next, false);
  }

  // Scrolls the page around the frame, and the frame, so `el` is on screen.
  // A form page's message comes into view with the title row and Save above it.
  function showBox(el) {
    if (!el) return;
    var head = el.previousElementSibling?.matches(".ext-form-head") ? el.previousElementSibling : el;
    head.scrollIntoView?.({ block: "nearest" });
    el.scrollIntoView?.({ block: "nearest" });
    port.post({ t: "show", top: head.getBoundingClientRect().top, bottom: el.getBoundingClientRect().bottom });
  }

  // Where a form's field is, with the height of the title row that covers the
  // top of the page added above it, the field's own height, and how far above the
  // field its label starts, or for the first row of a list the list's heading.
  function fieldBox(el) {
    // A file input is hidden in its label, which can sit in a labelled field.
    var hiddenIn = el.type === "file" && el.labels?.[0];
    var box = (hiddenIn || el).getBoundingClientRect();
    var head = el.closest("form")?.querySelector(":scope > .ext-form-head");
    var heading = el.closest(".ext-repeat")?.previousElementSibling;
    while (heading?.matches("[type=hidden]")) heading = heading.previousElementSibling;
    if (heading?.matches(".ext-repeat, :has(input, select, textarea, button)")) heading = null;
    // The label over a list of rows is not that of a field in a later one.
    var label = heading || (hiddenIn ? hiddenIn.parentElement : el).closest("label, .ext-field:not(:has(.ext-repeat))") || el.labels?.[0];
    var around = label?.getBoundingClientRect();
    // A checkbox's label can have more lines than the box beside it.
    var beside = around && /^(checkbox|radio)$/.test(el.type);
    var bottom = beside ? Math.max(box.bottom, around.bottom) : box.bottom;
    return {
      top: box.top - (head ? head.getBoundingClientRect().height : 0),
      bottom,
      height: bottom - box.top,
      label: around?.height ? Math.max(0, box.top - around.top) : 0
    };
  }
  // A field that keeps the focus while the window loses it, or that a redraw
  // gives it back to: it takes no new focus, so `focusin` leaves the page still.
  var kept = null;
  // `same`: `el` is the control that had the focus, drawn again.
  function putFocusBack(el, same) {
    if (same) kept = el;
    el?.focus({ preventScroll: true });
  }
  root.addEventListener("focusout", (e) => { kept = doc.activeElement === e.target ? e.target : null; });
  // A field that takes the focus comes into view below the title row. The
  // browser doesn't know what the row covers, and a scroll-margin is lost where
  // the frame runs in its own process.
  root.addEventListener("focusin", (e) => {
    var el = e.target;
    if (el === kept || !el.closest("form") || el.closest(".ext-form-head")) return;
    // One that was pressed is in view, and must not move under the pointer.
    if (downOn && [el, ...(el.labels || [])].some((part) => part.contains(downOn))) return;
    showField(el);
  });
  // After the browser's own scroll, and after a render has sent its height. The
  // render can have replaced the field with the one in `kept`.
  function showField(el) {
    setTimeout(() => {
      var now = doc.activeElement;
      if (now === el || (now === kept && !el.isConnected)) port.post({ t: "show", ...fieldBox(now) });
    });
  }

  // A form-level message where the toolkit puts one: under a form page's
  // title row, which holds Save, or just above a short form's buttons.
  function formError(form, text, reveal) {
    if (!form || !root.contains(form)) return;
    form.querySelector(":scope > .ext-error")?.remove();
    var box = doc.createElement("div");
    box.className = "ext-error";
    // Said once: a render that puts the message back doesn't say it again.
    if (reveal) box.setAttribute("role", "alert");
    box.textContent = text;
    var head = form.querySelector(":scope > .ext-form-head");
    var actions = form.querySelector(":scope > .actions, :scope > .form-actions");
    if (head) head.after(box);
    else if (actions) actions.before(box);
    else form.prepend(box);
    if (form.hasAttribute("data-guard") && !sameAsFirst(form)) changed.add(form);
    if (reveal) showBox(box);
  }

  var formFor = (action) => [...root.querySelectorAll("form[data-action]")].find((f) => f.dataset.action === action) || null;

  // The action of a form that has just opened, until a field of it has the
  // focus or the person presses elsewhere. What is typed in between is meant
  // for the form, so it runs no single-letter shortcut.
  var opened = null;
  var opening = (key) => opened !== null && key.length === 1 && !!formFor(opened);
  // The app asks for this once it has given the frame the keyboard. On touch a
  // field that is filled in already waits for a tap, as an existing record's
  // does in the app's own sheets: focus would open the keyboard.
  var focusOpened = () => {
    var form = opened === null ? null : formFor(opened);
    if (!form || (root.contains(doc.activeElement) && typing(doc.activeElement))) return;
    var field = [...form.querySelectorAll("input:not([type=hidden], [type=file]), textarea, select, .ext-select-button")]
      .find((el) => !el.disabled && !el.closest(".ext-form-head") && (el.checkVisibility?.() ?? true));
    if (field && !(field.value && doc.defaultView.matchMedia?.("(pointer: coarse)").matches)) field.focus();
  };
  root.addEventListener("focusin", (e) => { if (typing(e.target) || e.target.matches(".ext-select-button")) opened = null; });
  root.addEventListener("pointerdown", () => { opened = null; }, true);

  var render = (html, samePage) => {
    observer?.disconnect();
    var before = new Set([...root.querySelectorAll("form.ext-form")].map((f) => f.dataset.action));
    var was = fieldInUse();
    var tabbed = tabInUse();
    var control = samePage && !was && !submitted && !tabbed ? controlInUse() : null;
    if (samePage && (was || control || tabbed)) port.post({ t: "redraw", ...fieldBox(doc.activeElement) });
    suggested.hold();
    for (var stop of tabRows) stop();
    replaced = !!began;
    root.innerHTML = html;
    // The answer to a save: what was sent is no longer an edit, unless the
    // view found an error or the person typed on.
    if (submitted && was && was.el === sentField?.el && was.value === sentField.value && !root.querySelector(".ext-field-error, .ext-error, .ext-field.invalid")) was.edited = false;
    restore(was, samePage);
    var typed = was?.edited ? doc.activeElement : null;
    markChanged(typed?.form);
    var saved = submitted;
    // A form the frame checks itself, so the browser's bubbles never show.
    for (var form of root.querySelectorAll("form[data-action]")) form.noValidate = true;
    // A save the view sent back with errors: the first field with one takes focus.
    if (submitted) {
      submitted = 0;
      var bad = root.querySelector(".ext-field.invalid, .ext-field-error");
      var wrong = bad && (bad.matches(".ext-field") ? bad : bad.closest(".ext-field, fieldset") || bad.parentElement)?.querySelector("input:not([type=hidden]), textarea, select, button");
      // The redraw may have put the focus back on it already.
      if (wrong && wrong === doc.activeElement) showField(wrong);
      wrong?.focus();
      if (wrong) wrong.scrollIntoView?.({ block: "center" });
      // Only the form's own message: it sits by Save, which may be off screen.
      else showBox(root.querySelector("form .ext-error"));
    }
    autosaveDone(false);
    drawCharts(root);
    drawMergeItems();
    enhanceMenus(root);
    enhancePickers(root, suggest);
    var drawn = false;
    tabRows = enhanceTabs(root, () => { if (drawn) suggested.draw(shownPath, true); });
    if (control) restoreControl(control);
    if (tabbed) focusTab(tabbed, samePage);
    if (rowsPressed && samePage) focusRows(rowsPressed);
    rowsPressed = null;
    var results = root.querySelector("[data-results]")?.dataset.results || "";
    if (status.textContent !== results) status.textContent = results;
    enhancePhotoInputs(root);
    enhanceReorder(root, (list, order) => act({ action: list.dataset.reorder || "", data: { order }, inside: inChanged(list), quiet: true }));
    // After the pickers, which move field names onto hidden inputs.
    var guards = [...root.querySelectorAll("form[data-guard]")];
    var shownKeys = new Set(guards.map(guardKey));
    for (var key of [...firstFields.keys()]) if (!shownKeys.has(key)) firstFields.delete(key);
    for (var guarded of guards) {
      var back = guarded.dataset.guard === "ready" || !!guarded.querySelector(".ext-field-error, .ext-error");
      // While the person types, only the answer to a save has saved fields: a
      // data-refresh render is drawn with what they typed.
      if (!back && (!typed || saved)) firstFields.set(guardKey(guarded), drawnKey(guarded, typed));
      // Filled in for the person, or back with errors: leaving it asks first.
      if (back && !sameAsFirst(guarded)) changed.add(guarded);
    }
    var again = failed && formFor(failed.action);
    if (again && !again.querySelector(":scope > .ext-error")) formError(again, failed.text, false);
    observer = watchCharts(root);
    suggested.draw(shownPath, true);
    drawn = true;
    // The app clicks these when the key is pressed while it has the keyboard.
    port.post({ t: "keys", keys: [...root.querySelectorAll("[data-key]")].map((el) => el.dataset.key) });
    report();
    measure();
    // After the height, which can move the page. The app compares it with "redraw".
    if (kept && kept === doc.activeElement && (was || kept.closest("form")) && !kept.closest(".ext-form-head")) port.post({ t: "show", kept: true, ...fieldBox(kept) });
    // On a new page only a form that is the whole page has opened.
    var form = [...root.querySelectorAll(samePage ? "form.ext-form" : "form.ext-form-page")].find((f) => f.dataset.action && !(samePage && before.has(f.dataset.action)));
    if (form) opened = form.dataset.action;
    else if (!samePage) opened = null;
    if (form) port.post({ t: "opened" });
    // The app keeps the screen before this one on show until now.
    port.post({ t: "drawn" });
  };

  var suggested = suggestionRows(root, port, own, showBox);

  // The submit button of a form the app is still acting on. A render
  // replaces it; "idle" gives it back when the action ends without one.
  var saving = null;
  // The number of the form that was sent, until it ends: the render that
  // answers it may carry its errors.
  var submitted = 0;
  // The page shown, and a save on it the app could not make. A render of
  // the same page, such as one a refresh field asked for, keeps the message
  // until the form is sent again.
  var shownPath = null;
  var failed = null;
  var sent = null;
  // The field in use in the form when it was sent, and the page it was on.
  var sentField = null;
  // `error`: why the app could not save the form, shown by its Save.
  function idle(n, error) {
    rowsPressed = null;
    if (error && sent) {
      // A render during the save, such as one after a sync, dropped the text.
      if (!root.contains(sent) && sentField?.path === shownPath) {
        var field = [...(formFor(sent.dataset.action)?.querySelectorAll("[name]") || [])].filter((f) => f.name === sentField.name)[sentField.index];
        if (field && field.value === field.defaultValue) { field.value = sentField.value; markChanged(field.form); }
      }
      failed = { path: shownPath, action: sent.dataset.action, text: String(error) };
      formError(root.contains(sent) ? sent : formFor(failed.action), failed.text, true);
    }
    // A later render is no answer to it, and keeps the text in the field in use.
    if (submitted === n) submitted = 0;
    if (saving?.n === n) releaseSave();
  }
  function releaseSave() {
    if (!saving) return;
    saving.button.disabled = false;
    saving.button.removeAttribute("aria-busy");
    saving.button.textContent = saving.label;
    saving = null;
  }

  // The page still shows what it did before an action that is done, so until
  // it is drawn again a second press on the button is ignored: it would undo
  // a toggle, or act on a row that is gone.
  var pressed = new Map();
  var spent = [];
  var submits = (button) => button.type === "submit" && !!button.form;
  var pressValue = (button) => button.dataset.value ?? button.value;
  function keepPressed(n) {
    var press = pressed.get(n);
    pressed.delete(n);
    if (!press) return;
    var buttons = [...root.querySelectorAll("button[data-action]")].filter((b) => !submits(b) && b.dataset.action === press.action && pressValue(b) === press.value);
    // Not `disabled`, which would take focus away.
    for (var button of buttons) button.setAttribute("aria-disabled", "true");
    spent.push({ n, buttons });
  }
  function releasePressed(n) {
    for (var press of spent) if (press.n === n) for (var button of press.buttons) button.removeAttribute("aria-disabled");
    spent = spent.filter((p) => p.n !== n);
  }

  function draw(m) {
    var path = typeof m.path === "string" ? m.path : null;
    var samePage = path === shownPath;
    // The answer to a form that was sent always shows.
    if (samePage && m.told < (submitted ? formTold : tickTold)) { dropHeld(); return; }
    // A form open in a menu would close and lose what was ticked, so only the
    // answer to it is drawn before it closes.
    var menuForm = !submitted && root.querySelector("details.ext-more[open] > .ext-more-items > form");
    if (samePage && (pointerDown || menuForm || (composing && fieldInUse()))) { held = m; return; }
    composing = false;
    held = null;
    saving = null;
    pressed.clear();
    spent = [];
    shownPath = path;
    if (failed && failed.path !== shownPath) failed = null;
    render(String(m.html), samePage);
    ink.measure();
  }

  // "Merge with…" in the ⋯ menu of each record of `collection`, above Delete. The
  // app says whether it shows, and why it is `off`; the extension's HTML can't
  // hold one.
  var mergeItem = null;
  function drawMergeItems() {
    for (var old of root.querySelectorAll("[data-merge]")) old.remove();
    if (mergeItem?.off == null) return;
    for (var items of root.querySelectorAll(`[data-record^="${mergeItem.collection}/"] .ext-more:not(.tab-more) > .ext-more-items`)) {
      let ref = items.closest("[data-record]").dataset.record;
      if (!ref.startsWith(`${mergeItem.collection}/`)) continue;
      let item = doc.createElement("button");
      item.type = "button";
      item.dataset.merge = "";
      item.dataset.collapse = "always";
      item.disabled = !!mergeItem.off;
      var icon = doc.createElement("span");
      icon.className = "ext-icon";
      icon.innerHTML = mergeItem.svg;
      item.append(icon, "Merge with…");
      if (mergeItem.off) {
        var why = doc.createElement("span");
        why.className = "ext-aside";
        why.textContent = mergeItem.off;
        item.append(why);
      }
      item.addEventListener("click", () => port.post({ t: "merge", ref }));
      items.insertBefore(item, items.querySelector(":scope > .ext-danger"));
    }
  }

  port.onMessage((m) => {
    if (!m || typeof m !== "object") return;
    if (m.t === "render") draw(m);
    else if (m.t === "ink" || m.t === "ink-paths") ink.message(m);
    else if (m.t === "idle") {
      idle(m.n, m.error);
      pressed.delete(m.n);
      if (inFlight?.n === m.n) autosaveDone(true);
    }
    else if (m.t === "done") { autosaveKept(m.n); keepPressed(m.n); releasePressed(m.undone); }
    else if (m.t === "style") { style(m); drawCharts(root); measure(); }
    else if (m.t === "tile" && own) {
      var data = doc.documentElement.dataset;
      data.tile = m.tile === "compact" || m.tile === "medium" ? m.tile : "full";
      if (m.short) data.tileShort = ""; else delete data.tileShort;
      if (m.wide) data.tileWide = ""; else delete data.tileWide;
      data.phone = m.phone === true ? "on" : "off";
      if (m.screen === true) data.inScreen = ""; else delete data.inScreen;
      suggested.look();
    }
    // The dialog closed: the keyboard goes back to the menu that opened it.
    else if (m.t === "merge-closed") [...root.querySelectorAll("[data-merge]")].find((b) => b.closest("[data-record]").dataset.record === m.ref)?.closest(".ext-more").querySelector("summary").focus({ preventScroll: true });
    else if (m.t === "merge-item") { mergeItem = m; drawMergeItems(); }
    else if (m.t === "suggested-rows" || m.t === "decided" || m.t === "show-row" || m.t === "parts") suggested.message(m, shownPath);
    else if (m.t === "suggested") { var done = waiting.get(m.id); waiting.delete(m.id); done?.(Array.isArray(m.options) ? m.options : []); }
    else if (m.t === "key") { if (!opening(String(m.key))) press(shortcutTarget(root, String(m.key), !!m.shift)); }
    else if (m.t === "focus-form") focusOpened();
    else if (m.t === "scrolled") root.style.setProperty("--scrolled", `${Number(m.top) || 0}px`);
    else if (m.t === "escape") closeLayer();
    else if (m.t === "pick") { var item = menuItems[m.index]; if (item && root.contains(item.el)) item.el.click(); }
    else if (m.t === "reveal") {
      // Where the field being typed in is, so the app can keep it above the keyboard.
      var field = doc.activeElement;
      if (field && root.contains(field) && typing(field)) {
        port.post({ t: "typing", ...fieldBox(field) });
      }
    }
  });

  // The record under the pointer or with focus, so the app's AI key can ask
  // about it: the app sees only this frame, not what is in it.
  var pointed = "";
  // The buttons behind the app's menu last opened on a record.
  var menuItems = [];
  var record = (el) => (el && el.closest ? inRoot(el, "[data-record]") : null);
  var recordLabel = (el) => (el.querySelector("strong, h1, h2, h3, td")?.textContent || el.textContent || "").replace(/\s+/g, " ").trim().slice(0, 200);
  var point = (el) => {
    var ref = el?.dataset.record || "";
    if (ref === pointed) return;
    pointed = ref;
    port.post({ t: "point", ref, label: el ? recordLabel(el) : "" });
  };
  // Elsewhere on one record's page it is that record.
  var about = (el) => record(el) || root.querySelector(".ext-record-head[data-record]");
  root.addEventListener("pointerover", (e) => point(about(e.target)));
  root.addEventListener("focusin", (e) => point(about(e.target)));
  doc.documentElement.addEventListener("pointerleave", () => {
    if (!root.contains(doc.activeElement) || !about(doc.activeElement)) point(null);
    // Said again as the pointer comes back, also for the same record.
    pointed = null;
  });

  var leaveFor = (el, replace) => {
    var asks = !!changedForm();
    if (el.matches('[role="tab"]')) {
      if (el.getAttribute("aria-selected") === "true") return;
      // Until the question is answered, focus stays on the chosen tab.
      (asks ? el.parentElement.querySelector('[aria-selected="true"]') : el)?.focus({ preventScroll: true });
    }
    port.post({ t: "go", path: el.dataset.go || "", replace, confirm: asks ? { title: "Discard changes?", label: "Discard", danger: true } : null });
  };
  root.addEventListener("keydown", (e) => {
    var list = e.target.closest('.tab-row > [role="tablist"]');
    var tab = list && tabForKey(e, list);
    if (!tab) return;
    e.preventDefault();
    leaveFor(tab, true);
  });
  root.addEventListener("click", (e) => {
    var target = e.target;
    var ask = inRoot(target, "[data-ask]");
    if (ask) {
      e.preventDefault();
      ask.closest("details")?.removeAttribute("open");
      var about = record(ask);
      if (about) port.post({ t: "ask", ref: about.dataset.record, label: recordLabel(about) });
      return;
    }
    var tag = inRoot(target, "button[data-tag]");
    if (tag) { e.preventDefault(); port.post({ t: "tag", name: tag.dataset.tag || "" }); return; }
    var retry = inRoot(target, "[data-autosave-retry]");
    if (retry) { e.preventDefault(); autosave(retry.dataset.autosaveRetry, true); return; }
    var go = inRoot(target, "[data-go]");
    if (go) {
      e.preventDefault();
      leaveFor(go, false);
      return;
    }
    var ref = inRoot(target, "[data-ref]");
    if (ref) { e.preventDefault(); port.post({ t: "ref", ref: ref.dataset.ref || "" }); return; }
    var note = inRoot(target, "[data-note]");
    if (note) { e.preventDefault(); port.post({ t: "note", id: note.dataset.note || "" }); return; }
    var url = inRoot(target, "[data-url]");
    if (url) { e.preventDefault(); port.post({ t: "url", url: url.dataset.url || "" }); return; }
    var command = inRoot(target, "[data-command]");
    if (command) { e.preventDefault(); port.post({ t: "command", name: command.dataset.command }); return; }
    var exporting = inRoot(target, "[data-export]");
    if (exporting) { e.preventDefault(); port.post({ t: "export", collection: exporting.dataset.export || "" }); return; }
    var link = inRoot(target, "a");
    if (link) { e.preventDefault(); port.post({ t: "url", url: link.getAttribute("href") || "" }); return; }
    var button = inRoot(target, "button[data-action]");
    // A submit button inside a form reaches the view through the submit event.
    if (button && !submits(button)) {
      e.preventDefault();
      if (spent.some((p) => p.buttons.includes(button))) return;
      var action = button.dataset.action;
      // A list's Clear empties its search, so what was typed must not follow it.
      if (/^list:[^:]+:clear$/.test(action) && refreshing?.form?.dataset.action === action.replace(/clear$/, "search")) cancelRefresh();
      var value = pressValue(button);
      pressed.set(act({ action, data: { value }, confirm: confirmOf(button), inside: inChanged(button) }), { action, value });
      sendSearch();
      return;
    }
  });
  root.addEventListener("ext-picked", (e) => edited(e.target.closest("form")));
  root.addEventListener("input", (e) => {
    var input = e.target;
    edited(input.form);
    if (input.getAttribute?.("aria-invalid") === "true" && input.checkValidity?.()) clearProblem(input);
    if (input.matches?.("[data-autosave]")) {
      var s = saveState(input);
      if (s && !(inFlight && inFlight.name === input.name)) s.textContent = "";
      clearTimeout(timers.get(input.name));
      timers.set(input.name, setTimeout(() => autosave(input.name, false), AUTOSAVE_MS));
    }
    refreshSoon(input);
  });
  root.addEventListener("compositionstart", (e) => {
    if (android) return;
    composing = true;
    if (e.target.matches?.("[data-refresh]")) cancelRefresh();
  });
  root.addEventListener("compositionend", composed);
  root.addEventListener("focusout", composed);
  root.addEventListener("focusout", (e) => {
    if (e.target.matches?.("[data-autosave]")) autosave(e.target.name, false);
  });
  root.addEventListener("change", (e) => {
    var input = e.target;
    edited(input.form);
    if (!input.matches("input[data-action], select[data-action], textarea[data-action]")) return;
    var data = { value: input.type === "checkbox" ? input.checked : input.value };
    if (input.dataset.value != null) data.item = input.dataset.value;
    act({ action: input.dataset.action, data, inside: inChanged(input) });
    tickTold = told;
    sendSearch();
  });
  root.addEventListener("submit", (e) => {
    e.preventDefault();
    var form = e.target;
    if (!form.dataset.action) return;
    // Fields the browser finds wrong get their reason under them, and the
    // first takes focus; nothing is sent. Pressing an add or remove button
    // (a submitter with a value) sends the form as it is.
    if (!e.submitter?.value && !showProblems(form)) return;
    cancelRefresh();
    failed = null;
    sent = form;
    rowsPressed = null;
    if (e.submitter?.value) pressRows(e.submitter);
    var typedIn = fieldInUse();
    sentField = typedIn?.el.form === form ? { ...typedIn, path: shownPath } : null;
    var n = submitted = act({ action: form.dataset.action, data: fields(form, e.submitter), confirm: confirmOf(form), form: true });
    formTold = told;
    var button = e.submitter || form.querySelector("button[type=submit]");
    if (!button) return;
    releaseSave();
    saving = { n, button, label: button.textContent };
    button.disabled = true;
    button.setAttribute("aria-busy", "true");
    if (button.textContent === "Save") button.textContent = "Saving…";
  });
  // Dragging is the app's own; sortable lists use pointer events.
  root.addEventListener("dragstart", (e) => e.preventDefault());
  root.addEventListener("auxclick", (e) => e.preventDefault());

  // As in the app's own window (keys.ts), a held Escape does one step.
  keys.addEventListener("keydown", (e) => {
    if (e.key !== "Escape" || !e.repeat || e.isComposing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
  }, true);
  keys.addEventListener("keydown", (e) => {
    if (e.defaultPrevented) return;
    // Ctrl+Enter saves the form being typed in, or the page's only form.
    if ((e.ctrlKey || e.metaKey) && !e.altKey && e.key === "Enter") {
      var forms = root.querySelectorAll("form[data-guard]");
      var form = e.target.closest?.("form[data-action]") || (forms.length === 1 ? forms[0] : null);
      if (form && root.contains(form)) {
        e.preventDefault();
        var save = form.querySelector("[data-save], button[type=submit]");
        if (!save || !save.disabled) form.requestSubmit(save || undefined);
        return;
      }
    }
    if (e.ctrlKey || e.metaKey || e.altKey || e.key === "Escape") {
      // The app's own shortcuts still work while the frame has the keyboard,
      // but the app can't see that Undo or Redo was pressed in a field.
      if (own) {
        var field = typing(e.target) && !/^(checkbox|radio|button)$/.test(e.target.type);
        port.post({ t: "keydown", key: e.key, code: e.code, ctrl: e.ctrlKey, meta: e.metaKey, alt: e.altKey, shift: e.shiftKey, repeat: e.repeat, field });
        // On a Cyrillic or Greek layout the letter is that of the key's place.
        var letter = /^[^\x00-\x7f]$/.test(e.key) ? e.code.replace(/^Key/, "") : e.key;
        // The webview's own action for the combination (print, find, reload)
        // would run in the frame as well. Ctrl+Alt is AltGr on some layouts.
        if ((e.ctrlKey || e.metaKey) && !e.altKey && !EDITING.test(letter)) e.preventDefault();
      }
      return;
    }
    if (typing(e.target) || (e.key === " " && e.target.closest?.(SPACE_PRESSES))) return;
    if (opening(e.key)) return;
    var el = shortcutTarget(root, e.key, e.shiftKey);
    if (!el) return;
    e.preventDefault();
    press(el);
  });

  if (own) {
    // The webview's menu offers reload and back, which would navigate the frame.
    // A right-click on a record opens the app's menu for it instead, with
    // the record's own Open and ⋯ items; "pick" names the one chosen.
    doc.addEventListener("contextmenu", (e) => {
      if (typing(e.target)) return;
      e.preventDefault();
      var about = record(e.target);
      if (!about) return;
      menuItems = recordMenuItems(about);
      port.post({ t: "menu", ref: about.dataset.record, label: recordLabel(about), x: e.clientX, y: e.clientY,
        items: menuItems.map((i) => ({ label: i.label, icon: i.icon, danger: i.danger })) });
    });
    doc.addEventListener("toggle", measure, true);
    pane?.addEventListener("scroll", fit, { passive: true, capture: true });
    if (typeof ResizeObserver === "function") new ResizeObserver(measure).observe(doc.body);
    new doc.defaultView.MutationObserver(measure).observe(root, { childList: true, subtree: true, attributes: true });
  }
  port.post({ t: "ready" });
}
