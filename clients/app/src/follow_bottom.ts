import { onCleanup } from "solid-js";

// How close to the bottom, in pixels, still counts as at the bottom.
const NEAR = 48;

// Keeps a scrolled list at its newest content while the person is reading
// there: content that grows, such as a streaming reply, scrolls into view
// only when the list was at the bottom. `reveal(true)` always scrolls, for
// a message the person just added. `watch` keeps the bottom in view when the
// list is resized. `startAt` shows an item from its top instead, also while
// its drawings load, until the person scrolls or a message is revealed.
export function followBottom(list: () => HTMLElement | undefined) {
  let pinned = true;
  // Looked up each time, because an updated item can be drawn as a new element.
  let first: (() => HTMLElement | undefined) | undefined;
  let watched: HTMLElement | undefined;
  let resized: ResizeObserver | undefined;
  const measure = (el: HTMLElement) => { pinned = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR; };
  const watchItem = (item?: HTMLElement) => {
    if (item === watched) return;
    if (watched) resized?.unobserve(watched);
    if (item) resized?.observe(item);
    watched = item;
  };
  const letGo = () => {
    first = undefined;
    watchItem();
  };
  const reveal = (force = false) => {
    queueMicrotask(() => {
      const el = list();
      if (!el) return;
      if (force) letGo();
      const item = first?.();
      if (item) {
        watchItem(item);
        el.scrollTop += item.getBoundingClientRect().top - el.getBoundingClientRect().top;
        measure(el);
        return;
      }
      if (!(pinned || force)) return;
      el.scrollTop = el.scrollHeight;
      pinned = true;
    });
  };
  return {
    onScroll() {
      const el = list();
      if (el) measure(el);
    },
    reveal,
    startAt(item: () => HTMLElement | undefined) {
      first = item;
      reveal();
    },
    atBottom: () => pinned,
    watch(el: HTMLElement) {
      resized = new ResizeObserver(() => reveal());
      resized.observe(el);
      const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
      for (const event of events) el.addEventListener(event, letGo, { passive: true });
      onCleanup(() => resized!.disconnect());
    },
  };
}
