import { COARSE } from "~/ui/responsive";

const fields = new WeakMap<Element, [focusField: () => void, waiting: (() => HTMLElement | undefined) | undefined]>();

// When a button in `box` goes away or is disabled with focus on it, such as
// Accept, watchFocus (focus_return.ts) calls `focusField` instead of looking
// for a row or heading. Left on the page, focus would send what is typed next
// to the page's single-key shortcuts. `waiting`: the button of the next thing in
// `box` that waits, which comes before the field and before Undo.
export function keepFocus(box: HTMLElement, focusField: () => void, waiting?: () => HTMLElement | undefined) {
  fields.set(box, [focusField, waiting]);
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
  const button = !fields.get(box)![1] && next();
  if (button) button.focus({ preventScroll: true });
  else focusFieldOf(box);
}

// Whether a key was used last. The browser can't tell where the focus came from
// once what had it is gone, and would draw the ring after a tap too.
let keyed = false;
addEventListener("keydown", () => { keyed = true; }, true);
addEventListener("pointerdown", () => { keyed = false; }, true);

// On touch the box itself gets focus, as a field would open the keyboard.
export function focusFieldOf(box: Element) {
  const [focusField, waiting] = fields.get(box) ?? [], next = waiting?.();
  const ring = { focusVisible: keyed } as FocusOptions;
  if (next) next.focus(ring);
  else if (!window.matchMedia?.(COARSE).matches) focusField?.();
  if (dropped()) (box as HTMLElement).focus({ ...ring, preventScroll: true });
}
