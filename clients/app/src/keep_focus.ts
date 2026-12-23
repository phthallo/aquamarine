import { COARSE } from "~/ui/responsive";

const fields = new WeakMap<Element, () => void>();

// When a button in `box` goes away or is disabled with focus on it, such as
// Accept, watchFocus (focus_return.ts) calls `focusField` instead of looking
// for a row or heading. Left on the page, focus would send what is typed next
// to the page's single-key shortcuts.
export function keepFocus(box: HTMLElement, focusField: () => void) {
  fields.set(box, focusField);
}

export const keepsFocus = (el: Element) => el.isConnected && fields.has(el);

// A button just disabled is still the active element until the next frame.
export function dropped() {
  const at = document.activeElement;
  return !at || at === document.body || !at.isConnected || at.matches(":disabled");
}

// On touch the box itself gets focus, as a field would open the keyboard.
export function focusFieldOf(box: Element) {
  if (!window.matchMedia?.(COARSE).matches) fields.get(box)?.();
  if (dropped()) (box as HTMLElement).focus({ preventScroll: true });
}
