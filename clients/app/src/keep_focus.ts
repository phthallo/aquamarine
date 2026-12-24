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

// Runs what a press on Accept does. Pressed with the keyboard in a box of
// `keepFocus`, focus waits on the box, where Ctrl+Z is the app's and not the
// field's, then goes to `next`, such as Undo, unless it has been moved since.
export async function pressAccept(e: MouseEvent, run: () => unknown, next: () => HTMLElement | null) {
  let box = e.detail === 0 && e.target instanceof Element ? e.target.parentElement : null;
  while (box && !fields.has(box)) box = box.parentElement;
  box?.focus({ preventScroll: true });
  await run();
  if (!box || document.activeElement !== box) return;
  const button = next();
  if (button) button.focus({ preventScroll: true });
  else focusFieldOf(box);
}

// On touch the box itself gets focus, as a field would open the keyboard.
export function focusFieldOf(box: Element) {
  if (!window.matchMedia?.(COARSE).matches) fields.get(box)?.();
  if (dropped()) (box as HTMLElement).focus({ preventScroll: true });
}
