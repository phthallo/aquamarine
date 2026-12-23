import { createEffect, on, onCleanup, type Accessor } from "solid-js";

// The height of a one-line entry in the tray's log (today.css).
const LINE = 27;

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

// Hides what the write box and its strip cover when a note's tray runs out of
// height, and a log too short for one whole line, so that nothing under them
// takes a tap or the focus. `visibility` keeps the layout and the log's scroll
// position. Call the result with each element whose height matters; an element
// that is removed reports its new size once more.
export function hideCovered(tray: () => HTMLElement) {
  const observer = new ResizeObserver(() => {
    const parts = [...tray().children] as HTMLElement[];
    const composer = parts.find((el) => el.matches(".composer"));
    if (!composer) return;
    const top = Math.min(...[...composer.children].map((el) => el.getBoundingClientRect()).filter((r) => r.height).map((r) => r.top));
    for (const el of parts.slice(0, parts.indexOf(composer))) {
      const pad = parseFloat(getComputedStyle(el).paddingTop) || 0;
      const cut = el.matches(".tray-log") && el.childElementCount > 0 && el.clientHeight - 2 * pad < Math.min(LINE, el.scrollHeight - 2 * pad);
      el.style.visibility = cut || el.getBoundingClientRect().bottom > top + 1 ? "hidden" : "";
    }
  });
  onCleanup(() => observer.disconnect());
  return (el: HTMLElement) => observer.observe(el);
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
