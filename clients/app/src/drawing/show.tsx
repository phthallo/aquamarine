// Draws the drawings of a note where its text is shown. Their code loads with
// the first one; until then, and when it can't, the block's words stand there.
import { onCleanup } from "solid-js";
import { render } from "solid-js/web";
import type { Store } from "../store";

let screen: typeof import("../screens/drawing") | undefined;

// Draws `source` in `place` until the returned function is called.
export function showDrawing(place: HTMLElement, source: string, store: Store | undefined): () => void {
  let stop: (() => void) | undefined, gone = false;
  const draw = () => {
    if (gone) return;
    place.replaceChildren();
    const { NoteDrawing } = screen!;
    stop = render(() => <NoteDrawing store={store} text={source} />, place);
  };
  if (screen) draw();
  else {
    const pre = document.createElement("pre");
    pre.textContent = source;
    place.replaceChildren(pre);
    import("../screens/drawing").then((loaded) => { screen = loaded; draw(); }, (e) => console.warn("The drawings could not load", e));
  }
  return () => { gone = true; stop?.(); };
}

// Draws those in rendered Markdown (`drawings` of markdown_render.ts), also
// when it is rendered again, as a `ref` on its element.
export function showDrawings(el: HTMLElement, store: Store) {
  const shown = new Map<Element, () => void>();
  const update = () => {
    for (const [place, stop] of shown) if (!el.contains(place)) { stop(); shown.delete(place); }
    for (const place of el.querySelectorAll<HTMLElement>(".note-drawing")) {
      if (!shown.has(place)) shown.set(place, showDrawing(place, place.textContent!.replace(/\n$/, ""), store));
    }
  };
  // The text is put in after the element is made.
  const changes = new MutationObserver(update);
  changes.observe(el, { childList: true });
  update();
  onCleanup(() => { changes.disconnect(); for (const stop of shown.values()) stop(); });
}
