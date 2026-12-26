// How a row of tabs works in both its looks (styles/app/tabs.css). Tabs
// (tabs.tsx) uses it, and an extension's frame gets this file's source in
// front of frame.js, so it must not import anything.

// The tab a key moves to from the focused one, or null. In the Tiles look Up
// and Down go to the tile above and below; in a vertical list, to the tab
// before and after.
export function tabForKey(e, list) {
  if (e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return null;
  var tabs = [...list.querySelectorAll('[role="tab"]')].filter((tab) => !tab.disabled && !tab.hidden);
  var now = tabs.indexOf(e.target.closest('[role="tab"]'));
  if (now < 0) return null;
  var last = tabs.length - 1;
  var vertical = list.getAttribute("aria-orientation") === "vertical";
  if (e.key === "ArrowRight" || (vertical && e.key === "ArrowDown")) return tabs[now === last ? 0 : now + 1];
  if (e.key === "ArrowLeft" || (vertical && e.key === "ArrowUp")) return tabs[now ? now - 1 : last];
  if (e.key === "Home") return tabs[0];
  if (e.key === "End") return tabs[last];
  if (getComputedStyle(list).display !== "grid") return null;
  var column = tabs.filter((tab) => tab.offsetLeft === tabs[now].offsetLeft);
  return column[column.indexOf(tabs[now]) + ({ ArrowUp: -1, ArrowDown: 1 }[e.key] ?? NaN)] ?? null;
}

// The tab's label where the row cuts it off, else "".
export function cutLabel(tab) {
  var label = tab.querySelector(".tab-label");
  return label.scrollWidth > label.clientWidth || label.scrollHeight > label.clientHeight + 1 ? label.textContent : "";
}

// How much of the next tile shows at the end of a line that scrolls, and the
// least of it that has to be cut off, in pixels.
var NEXT_SHOWN = 28;
var NEXT_CUT = 16;

// The least that is left of a longer chosen tab before controls make room for
// it, and of any tab at all, in pixels.
var CHOSEN_KEPT = 96;
var TAB_KEPT = 44;

// On a touch phone, tiles that would take more than two lines take one, which
// scrolls sideways to the edge of the screen. Dragging is slow on e-ink, so
// they stay in lines there.
function fitTiles(row, list, tabs) {
  var root = row.ownerDocument.documentElement;
  var view = row.ownerDocument.defaultView;
  if (root.dataset.phone !== "on" || root.dataset.eink === "on" || !view.matchMedia?.("(pointer: coarse)").matches) return;
  if (new Set(tabs.map((tab) => tab.offsetTop)).size <= 2) return;
  var start = 0;
  var end = root.clientWidth;
  for (var box = row.parentElement; box && box !== root; box = box.parentElement) {
    if (getComputedStyle(box).overflowX === "visible") continue;
    start = box.getBoundingClientRect().left + box.clientLeft;
    end = start + box.clientWidth;
    break;
  }
  // Further away than a page's padding, the row is in a box of its own.
  var inset = (gap) => `${gap > 0 && gap <= 32 ? gap : 0}px`;
  var at = row.getBoundingClientRect();
  list.style.setProperty("--tiles-start", inset(at.left - start));
  list.style.setProperty("--tiles-end", inset(end - at.right));
  row.dataset.oneLine = "";
  // Where a tile would end at the edge, wider ones leave the last one cut, so
  // that it shows there is more.
  var left = list.getBoundingClientRect().left - list.scrollLeft;
  var boxes = tabs.map((tab) => tab.getBoundingClientRect());
  if (boxes.at(-1).right - left <= list.clientWidth) return;
  var last = boxes.findLastIndex((b) => b.left - left < list.clientWidth - NEXT_SHOWN);
  // The row is narrower than what shows of a next tile.
  if (last < 0) return;
  var missing = list.clientWidth + NEXT_CUT - (boxes[last].right - left);
  if (missing > 0) list.style.setProperty("--tile-extra", `${missing / (last + 1)}px`);
}

// Scrolls a line of tiles, and nothing around it, until `tab` is in view with
// a part of the tiles beside it.
function showTile(list, tab) {
  var width = list.clientWidth;
  var most = list.scrollWidth - width;
  if (!tab || most <= 0 || !("oneLine" in list.parentElement.dataset)) return;
  var left = list.getBoundingClientRect().left;
  var box = tab.getBoundingClientRect();
  var style = getComputedStyle(list);
  var before = tab.previousElementSibling ? NEXT_SHOWN + 8 : parseFloat(style.paddingLeft) || 0;
  var after = tab.nextElementSibling ? NEXT_SHOWN + 8 : parseFloat(style.paddingRight) || 0;
  var by = 0;
  if (box.left - left < before) by = box.left - left - before;
  else if (box.right - left > width - after) by = box.right - left - width + after;
  var to = Math.min(most, Math.max(0, list.scrollLeft + by));
  if (to > 0 && to < most) {
    by = to - list.scrollLeft;
    var next = [...list.children].map((t) => t.getBoundingClientRect()).find((b) => b.right - left - by > width);
    var shown = next ? width - (next.left - left - by) : NEXT_SHOWN;
    var cut = next ? next.right - left - by - width : NEXT_CUT;
    if (shown < NEXT_SHOWN) to += NEXT_SHOWN - shown;
    else if (cut < NEXT_CUT) to -= NEXT_CUT - cut;
  }
  if (Math.abs(to - list.scrollLeft) >= 1) list.scrollLeft = to;
}

// In a row of one line, hides the tabs that don't fit and shows the More menu
// for them; the chosen tab always stays. A grid of tiles shows every tab.
// Returns the hidden ones, or null while the row isn't drawn. `keep` shows More
// also when every tab fits.
function fitTabs(row, list, more, keep) {
  if (!row.clientWidth && !row.getClientRects().length) return null;
  var tabs = [...list.children];
  for (var tab of tabs) tab.hidden = false;
  more.hidden = !keep;
  delete row.dataset.oneLine;
  list.style.removeProperty("--tile-extra");
  list.style.removeProperty("--tab-room");
  if (getComputedStyle(list).display === "grid") {
    fitTiles(row, list, tabs);
    return [];
  }
  var gap = parseFloat(getComputedStyle(list).columnGap) || 0;
  var widths = tabs.map((t) => t.getBoundingClientRect().width);
  // Half a pixel covers rounding.
  if (widths.reduce((sum, w) => sum + w + gap, -gap) <= list.clientWidth + 0.5) return [];
  more.hidden = false;
  var chosen = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
  // A percentage in max-width would widen the list instead.
  if (widths[chosen] > list.clientWidth) {
    widths[chosen] = Math.max(TAB_KEPT, list.clientWidth);
    list.style.setProperty("--tab-room", `${widths[chosen]}px`);
  }
  var left = list.clientWidth + 0.5 - (chosen < 0 ? -gap : widths[chosen]);
  var full = false;
  return tabs.filter((t, i) => {
    if (i === chosen) return false;
    left -= widths[i] + gap;
    full ||= left < 0;
    t.hidden = full;
    return full;
  });
}

// How far each line of tiles was scrolled, by the row's name: the page that a
// tab opens has a row of its own, which starts where the last one was.
var tilesAt = new Map();

// Fits the row now and each time its width, its tabs or the app's look
// change, and calls `onFit` with the hidden tabs. Returns what stops it.
// `steps`: how many times the box around the row can move controls into More,
// by its data-fold, until the chosen tab fits or has CHOSEN_KEPT. `onFit` hears
// the step too.
export function watchTabs(row, onFit, steps = 0) {
  var list = row.querySelector('[role="tablist"]');
  var more = row.querySelector(":scope > .tab-more");
  var box = row.parentElement;
  var name = list.getAttribute("aria-label");
  var at = tilesAt.get(name) ?? 0;
  var shown = null;
  var size = "";
  // While a finger is on the tiles: where they were when it came down, and
  // whether the chosen one has to be shown once it is gone.
  var held = false;
  var from = 0;
  var late = false;
  var lifted = 0;
  var showChosen = () => {
    late = false;
    showTile(list, shown);
    at = list.scrollLeft;
  };
  var fitAt = (step) => {
    if (steps) box.dataset.fold = step;
    return fitTabs(row, list, more, step > 0);
  };
  var fit = () => {
    var step = 0;
    var hidden = fitAt(step);
    if (!hidden) return;
    while (step < steps && list.style.getPropertyValue("--tab-room") && list.clientWidth < CHOSEN_KEPT) hidden = fitAt(++step);
    var before = size;
    size = "";
    if ("oneLine" in row.dataset) {
      size = `${row.clientWidth} ${getComputedStyle(list.firstElementChild ?? list).fontSize}`;
      list.scrollLeft = at;
      // A wider row can't scroll as far; that is not a drag.
      from += list.scrollLeft - at;
      at = list.scrollLeft;
      var chosen = list.querySelector('[aria-selected="true"]');
      var other = chosen !== shown;
      shown = chosen;
      if (other || (size !== before && !held)) showChosen();
      else if (size !== before) late = true;
    }
    onFit(hidden, step);
    // The browser would drop the focus of what is in More now.
    var active = row.ownerDocument.activeElement;
    if ((steps ? box : row).contains(active) && (active.hidden || getComputedStyle(active).visibility === "hidden")) more.querySelector("button, summary")?.focus();
  };
  var touched = (e) => {
    var was = held;
    held = [...e.touches].some((touch) => list.contains(touch.target));
    if (held && !was) from = list.scrollLeft;
    if (held || !was || !late) return;
    clearTimeout(lifted);
    // The click comes a moment after the lift, and would miss a tile that moved.
    if (Math.abs(list.scrollLeft - from) >= 1) late = false;
    else lifted = setTimeout(() => { if (late && !held) showChosen(); }, 300);
  };
  for (var type of ["touchstart", "touchend", "touchcancel"]) list.addEventListener(type, touched, { passive: true });
  list.addEventListener("scroll", () => { if ("oneLine" in row.dataset) tilesAt.set(name, at = list.scrollLeft); }, { passive: true });
  // A press gives focus too: a line that moved under it would lose the click.
  list.addEventListener("focusin", (e) => { if (e.target.matches(":focus-visible")) showTile(list, e.target.closest('[role="tab"]')); });
  var resized = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
  // Folding changes the row's own width, so the box and what is beside the tabs are watched.
  for (var el of steps ? [box, more, ...box.children].filter((el) => el !== row) : [row]) resized?.observe(el);
  var changes = new MutationObserver(fit);
  changes.observe(list, { childList: true, characterData: true, subtree: true, attributeFilter: ["aria-selected"] });
  // Its attributes carry the look, the font and the density.
  changes.observe(row.ownerDocument.documentElement, { attributes: true });
  fit();
  return () => { resized?.disconnect(); changes.disconnect(); clearTimeout(lifted); };
}
