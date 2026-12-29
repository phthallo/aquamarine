import { onCleanup } from "solid-js";

// How close to the bottom, in pixels, still counts as at the bottom.
const NEAR = 48;

// Keeps a scrolled list at its newest content while the person is reading
// there: content that grows, such as a streaming reply, scrolls into view
// only when the list was at the bottom. `reveal(true)` always scrolls, for
// a message the person just added. `watch` keeps the bottom in view when the
// list is resized.
export function followBottom(list: () => HTMLElement | undefined) {
  let pinned = true;
  const reveal = (force = false) => {
    queueMicrotask(() => {
      const el = list();
      if (!el || !(pinned || force)) return;
      el.scrollTop = el.scrollHeight;
      pinned = true;
    });
  };
  return {
    onScroll() {
      const el = list();
      if (el) pinned = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
    },
    reveal,
    atBottom: () => pinned,
    watch(el: HTMLElement) {
      const resized = new ResizeObserver(() => reveal());
      resized.observe(el);
      onCleanup(() => resized.disconnect());
    },
  };
}
