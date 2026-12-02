// How close to the bottom, in pixels, still counts as at the bottom.
const NEAR = 48;

// Keeps a scrolled list at its newest content while the person is reading
// there: content that grows, such as a streaming reply, scrolls into view
// only when the list was at the bottom. `reveal(true)` always scrolls, for
// a message the person just added.
export function followBottom(list: () => HTMLElement | undefined) {
  let pinned = true;
  return {
    onScroll() {
      const el = list();
      if (el) pinned = el.scrollHeight - el.scrollTop - el.clientHeight <= NEAR;
    },
    reveal(force = false) {
      queueMicrotask(() => {
        const el = list();
        if (!el || !(pinned || force)) return;
        el.scrollTop = el.scrollHeight;
        pinned = true;
      });
    },
  };
}
