// The tabs of a pane that stay loaded while another is shown. Loaded with
// pane_moves.ts; until then a hidden tab is unloaded.
import { isTyping } from "./keys";
import { leaves, type Layout, type Widget } from "./layout";
import { PANE_SHOWN } from "./ui/responsive";

// A widget as it is drawn, with its buttons in the pane's title bar.
export interface Body { el: HTMLElement; tools: HTMLElement }

export interface TabHost {
  tiles: HTMLElement;
  narrow: () => boolean;
  layout: () => Layout;
  // A value as text, the same for equal ones.
  stable: (value: unknown) => string;
}

// How many hidden tabs stay loaded, over all panes.
const KEPT_TABS = 6;
// The widgets, and the screens in a pane, that may stay. The others ask the
// server on a timer, hear keys in the whole window or count time.
const KEEPS = /^(note|page|pages|task|tasks|saved-view|view|tag|calendar|week|week-report|toc|links|tags|counts|recent|projects)$/;
// These keep the words typed in them on their own.
const SAVES = /^(today|needs|channels|ai-chat)$/;
const screenOf = (w: Widget) => (w.kind === "screen" ? w.route || "today" : w.kind).split("/")[0];

export function paneTabs(ws: TabHost) {
  const { tiles } = ws;
  // Where each part of the panes was scrolled to, which an element loses when
  // it is moved or hidden.
  const scrolled = new Map<Element, [number, number]>();
  function onScroll(e: Event) {
    const t = e.target as Element;
    if (t.clientHeight) scrolled.set(t, [t.scrollTop, t.scrollLeft]);
  }
  function scrollBack(within: Element) {
    for (const [t, [top, left]] of scrolled) {
      if (!t.isConnected) scrolled.delete(t);
      else if (within.contains(t)) {
        t.scrollTop = top;
        t.scrollLeft = left;
      }
    }
  }
  tiles.addEventListener("scroll", onScroll, true);

  // Fields with words typed in them. A note saves its text and its title.
  const fields = new Set<HTMLInputElement | HTMLTextAreaElement>();
  function onInput(e: Event) {
    const t = e.target;
    if ((t instanceof HTMLInputElement || t instanceof HTMLTextAreaElement) && isTyping(t) && !t.matches(".title-input")) fields.add(t);
  }
  tiles.addEventListener("input", onInput, true);
  function typedIn(body: Element) {
    for (const f of fields) if (!f.value.trim()) fields.delete(f);
    return [...fields].some((f) => body.contains(f));
  }

  // The bodies hidden now, the one hidden last at the end.
  let hidden: HTMLElement[] = [];
  // The layout each widget was last in.
  const seenIn = new WeakMap<Widget, Layout>();

  return {
    scrollBack,
    // Which of the bodies that aren't shown to unload. `live`: the widgets in
    // the panes; a closed one isn't.
    unload<B extends Body>(off: [Widget, B][], live: Set<Widget>): [Widget, B][] {
      for (const w of live) seenIn.set(w, ws.layout());
      const now = off.map(([, b]) => b.el);
      const back = hidden.filter((el) => !now.includes(el)), gone = now.filter((el) => !hidden.includes(el));
      hidden = [...hidden.filter((el) => now.includes(el)), ...gone];
      back.forEach(scrollBack);
      for (const el of gone) el.querySelectorAll<HTMLMediaElement>("audio, video").forEach((m) => m.pause());
      if (back.length || gone.length) document.dispatchEvent(new Event(PANE_SHOWN));

      let room = ws.narrow() ? 0 : KEPT_TABS;
      const out = off.sort(([, a], [, b]) => hidden.indexOf(b.el) - hidden.indexOf(a.el)).filter(([w, { el, tools }]) => {
        // An extension's code goes on in its frame.
        if (live.has(w) && KEEPS.test(screenOf(w)) && !el.querySelector("iframe") && --room >= 0) return false;
        // Words typed in it stay, in a closed pane for as long as Undo can
        // bring that back.
        if (SAVES.test(screenOf(w)) || seenIn.get(w) !== ws.layout() || !typedIn(el)) return true;
        if (!live.has(w)) { el.remove(); tools.remove(); }
        return false;
      });
      hidden = hidden.filter((el) => !out.some(([, b]) => b.el === el));
      return out;
    },
    // Puts this window's own widgets in the place of the same ones in `next`,
    // so what is open in them stays.
    adopt(from: Layout, next: Layout) {
      const widgets = (l: Layout) => leaves(l).flatMap((n) => (n.type === "leaf" ? n.widgets.map((w, i) => ({ w, i, n })) : []));
      const mine = widgets(from);
      for (const { w, i, n } of widgets(next)) {
        const at = mine.findIndex((m) => ws.stable(m.w) === ws.stable(w));
        if (at >= 0) n.widgets[i] = mine.splice(at, 1)[0].w;
      }
    },
    dispose() {
      tiles.removeEventListener("scroll", onScroll, true);
      tiles.removeEventListener("input", onInput, true);
    }
  };
}
