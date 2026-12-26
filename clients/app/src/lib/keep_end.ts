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

// While a log shows its end, hides the line that its top edge cuts.
export function wholeLines(log: HTMLElement) {
  const fit = () => {
    log.style.clipPath = "";
    if (log.scrollTop <= 0 || log.scrollHeight - log.scrollTop - log.clientHeight >= 2) return;
    const { top } = log.getBoundingClientRect();
    const range = document.createRange();
    for (const said of log.querySelectorAll(".tray-said")) {
      range.selectNodeContents(said);
      const line = [...range.getClientRects()].find((r) => r.top < top && r.bottom > top);
      // 2px: descenders can reach past the box of their text.
      if (line) return void (log.style.clipPath = `inset(${line.bottom - top + 2}px 0 0)`);
    }
  };
  const observer = new ResizeObserver(fit);
  observer.observe(log);
  log.addEventListener("scroll", fit, { passive: true });
  onCleanup(() => observer.disconnect());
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
