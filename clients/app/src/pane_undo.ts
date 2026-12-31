// Undo and Redo for the changes of the workspace's panes, on the app's own
// list (notify.ts). Loaded with pane_moves.ts.
import { isTyping } from "./keys";
import type { Layout, LayoutNode, Tab } from "./layout";
import { GONE, notice, Refused, silentUndo } from "./notify";

// The panes and the main view's tabs before a change.
export interface Before { back: () => LayoutNode; tabs: Tab[]; tab: Tab }

export interface Panes {
  // Another object once other panes took the place of these, from another
  // device or another workspace.
  layout: () => Layout;
  before: () => Before;
  // Saves and draws the panes after an undo; `tab`: another tab is open.
  changed: (tab: boolean) => void;
}

// Resizes with the arrow keys this soon after each other are one change.
const BURST_MS = 2000;

export function paneUndo(ws: Panes) {
  // Goes up with each edit of text. The panes are then no longer the last
  // thing done, so Ctrl+Z leaves them alone.
  let typed = 0;
  const onTyped = (e: Event) => {
    if (isTyping(e.target) && (!(e instanceof KeyboardEvent) || /^(Enter|Backspace|Delete)$/.test(e.key))) typed++;
  };
  const heard = ["input", "paste", "cut", "keydown"];
  for (const name of heard) document.addEventListener(name, onTyped, true);
  let burst: { at: number; stale: () => boolean } | null = null;

  return {
    // Called after the change; `quiet` has Ctrl+Z but no notice.
    record(text: string, was: Before, { quiet = false, keys = false } = {}) {
      const now = Date.now();
      if (keys && burst && !burst.stale() && now - burst.at < BURST_MS) {
        burst.at = now;
        return;
      }
      const layout = ws.layout(), at = typed;
      const stale = () => ws.layout() !== layout || typed !== at;
      let to = was, left = ws.before();
      // Undo and redo are the same: go to the other side of the change.
      const run = () => {
        if (ws.layout() !== layout) throw new Refused(GONE);
        burst = null;
        const here = ws.before(), open = here.tab;
        layout.root = to.back();
        // Of the main view's tabs, only those the change took out or put in.
        const tabs = layout.tabs.filter((t) => to.tabs.includes(t) || !left.tabs.includes(t));
        to.tabs.forEach((t, i) => { if (!left.tabs.includes(t)) tabs.splice(i, 0, t); });
        if (!tabs.length) tabs.push({ route: "today" });
        layout.tabs = tabs;
        layout.active = Math.max(0, tabs.indexOf(left.tabs.includes(to.tab) && tabs.includes(open) ? open : to.tab));
        [to, left] = [{ ...left, back: here.back }, to];
        // The dividers are drawn again: the one with the focus keeps it.
        const dividers = () => [...document.querySelectorAll<HTMLElement>(".tiles > .divider")];
        const at = dividers().findIndex((d) => d === document.activeElement);
        ws.changed(tabs[layout.active] !== open);
        if (at >= 0) dividers()[at]?.focus();
      };
      burst = keys ? { at: now, stale } : null;
      if (quiet) silentUndo(text, run, run, { stale, newest: true });
      else notice({ text, undo: { run, redo: run, stale, newest: true } });
    },
    dispose() {
      for (const name of heard) document.removeEventListener(name, onTyped, true);
    }
  };
}
