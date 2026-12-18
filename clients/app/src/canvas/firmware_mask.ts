// Where the Supernote firmware may ink while a canvas holds it
// (./firmware_ink.ts): the canvas as far as it shows, less the controls,
// menus and dialogs over it. Kept up to date as those open, move and resize.
import type { Box } from "./firmware_ink";

// Controls over a canvas. A pen over anything else that covers the canvas
// turns the ink off instead (ink_layer.tsx).
export const MASKED = "[data-canvas-chrome], .canvas-ink-tools, [data-bottom-chrome], [data-popper-positioner], [role=dialog], [role=alertdialog], [role=menu], [role=listbox]";
// Room for a menu still scaling in when it is measured.
const MARGIN = 4;

export interface Mask { area: Box; controls: Box[] }

export function maskOf(root: Element): Mask {
  const vv = window.visualViewport;
  const r = root.getBoundingClientRect();
  // The keyboard shrinks the visual viewport, not always the window.
  const area = clip(r, {
    left: vv?.offsetLeft ?? 0,
    top: vv?.offsetTop ?? 0,
    right: (vv?.offsetLeft ?? 0) + (vv?.width ?? innerWidth),
    bottom: (vv?.offsetTop ?? 0) + (vv?.height ?? innerHeight)
  });
  const controls: Box[] = [];
  for (const el of document.querySelectorAll(MASKED)) {
    // A dialog the canvas sits in is not over it.
    if (el.contains(root)) continue;
    const b = el.getBoundingClientRect();
    if (!b.width || !b.height) continue;
    const c = clip({ left: b.left - MARGIN, top: b.top - MARGIN, right: b.right + MARGIN, bottom: b.bottom + MARGIN }, area);
    if (c.right > c.left && c.bottom > c.top) controls.push(c);
  }
  return { area, controls };
}

function clip(a: Box, b: Box): Box {
  const left = Math.max(a.left, b.left), top = Math.max(a.top, b.top);
  return { left, top, right: Math.max(left, Math.min(a.right, b.right)), bottom: Math.max(top, Math.min(a.bottom, b.bottom)) };
}

// Calls `send` with the mask now and on every change after, at most once a
// frame: the canvas or a control resizing, one added or removed, an animation
// ending where it moved, the window or keyboard resizing.
export function watchMask(root: Element, send: (m: Mask) => void): () => void {
  let frame = 0;
  const update = () => {
    if (frame) return;
    frame = requestAnimationFrame(() => { frame = 0; observe(); send(maskOf(root)); });
  };
  const sizes = new ResizeObserver(update);
  let seen = new Set<Element>();
  const observe = () => {
    const now = new Set<Element>([root, ...document.querySelectorAll(MASKED)]);
    for (const el of now) if (!seen.has(el)) sizes.observe(el);
    for (const el of seen) if (!now.has(el)) sizes.unobserve(el);
    seen = now;
  };
  const added = new MutationObserver(update);
  added.observe(document.body, { childList: true, subtree: true, attributes: true, attributeFilter: ["hidden", "style", "class", "data-expanded"] });
  const vv = window.visualViewport;
  const LAYOUT = ["resize", "orientationchange", "scroll"] as const;
  for (const type of LAYOUT) window.addEventListener(type, update, true);
  vv?.addEventListener("resize", update);
  vv?.addEventListener("scroll", update);
  document.addEventListener("animationend", update, true);
  document.addEventListener("transitionend", update, true);
  observe();
  send(maskOf(root));
  return () => {
    cancelAnimationFrame(frame);
    sizes.disconnect();
    added.disconnect();
    for (const type of LAYOUT) window.removeEventListener(type, update, true);
    vv?.removeEventListener("resize", update);
    vv?.removeEventListener("scroll", update);
    document.removeEventListener("animationend", update, true);
    document.removeEventListener("transitionend", update, true);
  };
}
