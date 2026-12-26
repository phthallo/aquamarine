import { createEffect, on, onCleanup, type Accessor } from "solid-js";

// The height of a one-line entry in the tray's log: its line and 6px of
// padding (today.css).
const lineOf = (log: HTMLElement) => {
  const said = log.querySelector(".tray-said");
  return ((said && parseFloat(getComputedStyle(said).lineHeight)) || 21) + 6;
};

// A ref for a box that scrolls. When the box gets shorter while its end is in
// view, the end stays in view.
export function keepEnd(el: HTMLElement) {
  let height = 0;
  const observer = new ResizeObserver(() => {
    const now = el.clientHeight;
    if (now < height && el.scrollHeight - el.scrollTop - height < 2) el.scrollTop = el.scrollHeight;
    height = now;
  });
  observer.observe(el);
  onCleanup(() => observer.disconnect());
}

// Leaves out the preview of what a message adds when, next to it, the typed
// words have less than three times the box's lowest height and do not fit.
function fitPreview(composer: HTMLElement) {
  const preview = composer.querySelector<HTMLElement>(".tray-preview");
  const box = composer.querySelector("textarea");
  if (!preview || !box) return;
  preview.style.display = "";
  if (box.clientHeight >= Math.min(box.scrollHeight, 3 * parseFloat(getComputedStyle(box).minHeight))) return;
  preview.style.display = "none";
  // The height that keepHeight set includes the preview.
  preview.parentElement!.style.minHeight = "";
}

// Hides what the write box and its strip cover when a note's tray runs out of
// height, and a log too short for one whole line, so that nothing under them
// takes a tap or the focus. `visibility` keeps the layout and the log's scroll
// position. Call the result with each element whose height matters; an element
// that is removed reports its new size once more. A docked tray gives a hidden
// log's room to the write box.
export function hideCovered(tray: () => HTMLElement) {
  const observer = new ResizeObserver(() => {
    const parts = [...tray().children] as HTMLElement[];
    const composer = parts.find((el) => el.matches(".composer"));
    if (!composer) return;
    const log = parts.find((el) => el.matches(".tray-log"));
    const closed = log?.style.display === "none";
    if (log) log.style.display = "";
    if (tray().matches(".docked")) fitPreview(composer);
    const top = Math.min(...[...composer.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top));
    for (const el of parts.slice(0, parts.indexOf(composer))) {
      const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
      const cut = el === log && el.childElementCount > 0 && el.clientHeight - 2 * pad < Math.min(lineOf(el), el.scrollHeight - 2 * pad);
      el.style.visibility = cut || el.getBoundingClientRect().bottom > top + 1 ? "hidden" : "";
    }
    if (!log || !tray().matches(".docked")) return;
    if (log.style.visibility) log.style.display = "none";
    else if (closed) log.scrollTop = log.scrollHeight;
  });
  onCleanup(() => observer.disconnect());
  return (el: HTMLElement) => observer.observe(el);
}

// While a log shows its end, hides the entry that its top edge cuts. What has
// the focus is never hidden. A log at its highest gives the room of what it
// hides to what is above it; any other would grow into that room, so there, as
// in the last entry, only the cut line goes when the entry leaves more than a
// line empty.
export function wholeLines(log: HTMLElement) {
  const fit = () => {
    log.style.clipPath = log.style.marginTop = "";
    if (log.scrollTop <= 0 || log.scrollHeight - log.scrollTop - log.clientHeight >= 2) return;
    const { top } = log.getBoundingClientRect();
    const cuts = (r: DOMRect) => r.top < top - 1 && r.bottom > top + 1;
    const cut = [...log.children].find((el) => cuts(el.getBoundingClientRect()));
    if (!cut) return;
    let end = cut.getBoundingClientRect().bottom;
    const { marginTop, maxHeight } = getComputedStyle(log);
    const highest = log.offsetHeight >= parseFloat(maxHeight) - 1;
    if (cut === log.lastElementChild || (!highest && end - top > lineOf(log))) {
      end = top;
      const range = document.createRange();
      const words = document.createTreeWalker(cut, NodeFilter.SHOW_TEXT);
      while (words.nextNode()) {
        range.selectNodeContents(words.currentNode);
        // 2px: descenders can reach past the box of their text.
        for (const line of range.getClientRects()) if (cuts(line)) end = Math.max(end, line.bottom + 2);
      }
    }
    const at = document.activeElement;
    if (end > top && !(at && cut.contains(at) && at.getBoundingClientRect().top < end)) {
      log.style.clipPath = `inset(${end - top}px 0 0)`;
      if (highest) log.style.marginTop = `${parseFloat(marginTop) - (end - top)}px`;
    }
  };
  const size = new ResizeObserver(fit);
  size.observe(log);
  const words = new MutationObserver(fit);
  words.observe(log, { childList: true, characterData: true, subtree: true });
  log.addEventListener("scroll", fit, { passive: true });
  log.addEventListener("focusin", fit);
  log.addEventListener("focusout", fit);
  onCleanup(() => { size.disconnect(); words.disconnect(); });
}

// For an element whose content changes as the member types. It grows with its
// content and does not shrink again until its width or `choice` changes.
export function keepHeight(el: HTMLElement, choice: Accessor<unknown>) {
  let width = 0;
  const keep = () => { el.style.minHeight = `${el.offsetHeight}px`; };
  const fit = () => { el.style.minHeight = ""; keep(); };
  const observer = new ResizeObserver(() => {
    if (el.offsetWidth === width) return keep();
    width = el.offsetWidth;
    fit();
  });
  observer.observe(el);
  createEffect(on(choice, fit, { defer: true }));
  onCleanup(() => observer.disconnect());
}
