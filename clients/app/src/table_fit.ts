// Tables in a note on a phone. One wider than the page shows each row as a
// block: its first cell is the title, and the others are under each other
// beside their column's name. styles/table_fit.css draws it.
import { onCleanup } from "solid-js";
import { NARROW } from "./ui/responsive";

import "./styles/table_fit.css";

export const onPhone = () => !!window.matchMedia?.(NARROW).matches;

// Marks the empty cells and gives each cell its column's name, for the stacked
// layout to show. A table with no header row, with no text in it, or with
// cells that span others has no names to give: false.
export function markCells(table: HTMLTableElement) {
  for (const row of table.rows) for (const cell of row.cells) {
    cell.toggleAttribute("data-empty", !cell.textContent!.trim() && !cell.querySelector("img, svg, input, video, audio, iframe, canvas"));
  }
  const [head, ...rows] = table.rows;
  const heads = [...(head?.cells ?? [])];
  if (!rows.length || heads.some((c) => c.tagName !== "TH") || [...table.rows].some((row) => [...row.cells].some((c) => c.colSpan > 1 || c.rowSpan > 1))) return false;
  const names = heads.map((c) => c.textContent!.trim());
  for (const row of rows) [...row.cells].forEach((cell, i) => {
    const name = names[i] ?? "";
    if (cell.dataset.label !== name) cell.dataset.label = name;
  });
  return names.some(Boolean);
}

// Stacks the table if its columns don't fit, and puts it back if they do.
export function fitTable(table: HTMLTableElement) {
  const box = table.closest<HTMLElement>(".table-scroll") ?? table;
  // The table can be much shorter unstacked. Its height is kept while it is
  // measured, or a page scrolled near its end would be scrolled up.
  if (table.dataset.stacked) box.style.minHeight = `${box.offsetHeight}px`;
  table.removeAttribute("data-stacked");
  if (onPhone() && box.scrollWidth > box.clientWidth) table.dataset.stacked = markCells(table) ? "named" : "plain";
  box.style.removeProperty("min-height");
}

// Calls `run` when the width of `el` changes, the first time included, and
// before the browser paints it. A keyboard that opens changes only the height.
// A note as wide as text gets keeps its width when a window stops being a
// phone's, so that is watched too.
export function onWidth(el: HTMLElement, run: () => void) {
  let width = -1;
  const sizes = new ResizeObserver(() => {
    if (el.clientWidth === width) return;
    width = el.clientWidth;
    run();
  });
  sizes.observe(el);
  const phone = window.matchMedia?.(NARROW);
  phone?.addEventListener("change", run);
  return () => { sizes.disconnect(); phone?.removeEventListener("change", run); };
}

// Keeps the tables of rendered Markdown fitted, as a `ref` on its element.
export function fitTables(el: HTMLElement) {
  const fit = () => el.querySelectorAll<HTMLTableElement>("table:not(.comparison)").forEach(fitTable);
  const changes = new MutationObserver(fit);
  changes.observe(el, { childList: true, subtree: true });
  const stop = onWidth(el, fit);
  onCleanup(() => { changes.disconnect(); stop(); });
}
