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

// In the Text look, hides the tabs that don't fit and shows the More menu for
// them; the chosen tab always stays. Tiles shows every tab. Returns the hidden
// ones, or null while the row has no size.
function fitTabs(row, list, more) {
  if (!row.clientWidth) return null;
  var tabs = [...list.children];
  for (var tab of tabs) tab.hidden = false;
  more.hidden = true;
  if (getComputedStyle(list).display === "grid") return [];
  var gap = parseFloat(getComputedStyle(list).columnGap) || 0;
  var widths = tabs.map((t) => t.getBoundingClientRect().width);
  // Half a pixel covers rounding.
  if (widths.reduce((sum, w) => sum + w + gap, -gap) <= list.clientWidth + 0.5) return [];
  more.hidden = false;
  var chosen = tabs.findIndex((t) => t.getAttribute("aria-selected") === "true");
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

// Fits the row now and each time its width, its tabs or the app's look
// change, and calls `onFit` with the hidden tabs. Returns what stops it.
export function watchTabs(row, onFit) {
  var list = row.querySelector('[role="tablist"]');
  var more = row.querySelector(":scope > .tab-more");
  var fit = () => {
    var hidden = fitTabs(row, list, more);
    if (hidden) onFit(hidden);
  };
  var size = typeof ResizeObserver === "function" ? new ResizeObserver(fit) : null;
  size?.observe(row);
  var changes = new MutationObserver(fit);
  changes.observe(list, { childList: true, characterData: true, subtree: true, attributeFilter: ["aria-selected"] });
  // Its attributes carry the look, the font and the density.
  changes.observe(row.ownerDocument.documentElement, { attributes: true });
  fit();
  return () => { size?.disconnect(); changes.disconnect(); };
}
