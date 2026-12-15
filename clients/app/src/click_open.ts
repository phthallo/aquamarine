// A mouse click opens a route in the current tab and a double click opens it
// in a new tab. The single click waits out the double-click window so the
// second click still lands on the element the first one hit. Keyboard
// activation, modified clicks and clicks inside menus, dialogs and editable
// text keep their usual immediate behaviour.

import { nextTask } from "./next_task";

const DOUBLE_CLICK_MS = 225;

export interface OpenTarget {
  path: string;
  extra?: Record<string, unknown> | undefined;
}

const EXEMPT = "[role=menu], [role=menuitem], [role=dialog], [role=listbox], dialog, [contenteditable=true]";

export function doubleClickOpensTab(preferences: Record<string, unknown>) {
  return preferences.double_click_new_tab === true;
}

export function doubleClickMs(preferences: Record<string, unknown>) {
  return Number(preferences.double_click_ms) || DOUBLE_CLICK_MS;
}

const keyOf = (t: OpenTarget) => JSON.stringify([t.path, t.extra || {}]);

export function clickOpener(o: {
  enabled(): boolean;
  delay(): number;
  current(t: OpenTarget): void;
  newTab(t: OpenTarget): void;
}) {
  let click: MouseEvent | null = null;
  // The click that already opened something: one open per click.
  let handled: MouseEvent | null = null;
  let pending: { key: string; run: () => void; timer: ReturnType<typeof setTimeout> } | null = null;

  const cancel = () => {
    if (pending) clearTimeout(pending.timer);
    pending = null;
  };
  // A new click sequence ends the last one's double-click window, so its
  // open runs before the new click does anything, such as switching tabs.
  const flush = () => {
    const run = pending?.run;
    cancel();
    run?.();
  };

  // Keyboard activation dispatches a click with detail 0.
  const qualifies = (e: MouseEvent) =>
    e.button === 0 && e.detail > 0 && !e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey &&
    !(e.target instanceof Element && e.target.closest(EXEMPT));

  return {
    // The second press of a double click on a link would select its text.
    mousedown(e: MouseEvent) {
      if (e.detail === 2 && o.enabled() && qualifies(e) && e.target instanceof Element && e.target.closest('a[href^="#/"]')) e.preventDefault();
    },
    // Called first for every click, in the window's capture phase.
    track(e: MouseEvent) {
      if (e.detail <= 1) flush();
      click = qualifies(e) ? e : null;
      // Handlers that stop propagation skip `release`.
      if (click) nextTask(() => { if (click === e) click = null; });
    },
    // Called last for every click, in the window's bubble phase, so code
    // that runs after an await is no longer treated as part of the click.
    release(e: MouseEvent) {
      if (click === e) click = null;
    },
    // Opens `t` as the click being handled asks and returns true, or runs
    // `otherwise` and returns false when no qualifying click is in progress.
    // With the preference off, a click opens at once in the current tab and
    // a double click opens nothing more, leaving it to the feature.
    open(t: OpenTarget, otherwise: () => void) {
      const e = click;
      if (!e) {
        cancel();
        otherwise();
        return false;
      }
      if (handled === e) return true;
      handled = e;
      if (!o.enabled()) {
        cancel();
        if (e.detail === 1) o.current(t);
        return true;
      }
      const key = keyOf(t);
      if (e.detail === 1) {
        const run = () => o.current(t);
        pending = { key, run, timer: setTimeout(() => { pending = null; run(); }, o.delay()) };
      } else if (e.detail === 2 && pending?.key === key) {
        // A second click after the first one already opened, or on
        // something else, is not a double click on this target.
        cancel();
        o.newTab(t);
      }
      return true;
    },
    dispose: cancel
  };
}
