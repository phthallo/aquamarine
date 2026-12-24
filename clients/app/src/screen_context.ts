import { createEffect, createSignal, on, onCleanup } from "solid-js";
import { collectContext } from "./ai_refs";
import type { AiContext } from "./types";

// What is selected on the screen, as the AI is asked about it. Focus or a
// selection inside an AI surface or the composer keeps what was there
// before, so pressing Ctrl+J and typing the question does not count the box
// itself as the selection.
const [context, setContext] = createSignal<{ route: string; context: AiContext } | null>(null);

const outsideAi = (el: Element | null) => !!el && !el.closest("[data-ai-ui], .today-tray");

// The screen as it is now, with the selection from before the box took focus.
export function screenContext(route: string): AiContext {
  const kept = context();
  if (kept?.route !== route) return collectContext(route, true);
  return { ...kept.context, ...collectContext(route, false) };
}

// Called as Ctrl+J is pressed, before focus moves to the composer.
export function keepScreenContext(route: string) {
  setContext({ route, context: collectContext(route, true) });
}

// Opening a pane beside the screen moves the screen in the document, which
// drops its selection. What was selected counts until the next click or key.
let held = false;
export function holdScreenContext() {
  held = true;
  const release = () => { held = false; };
  document.addEventListener("pointerdown", release, { capture: true, once: true });
  document.addEventListener("keydown", release, { capture: true, once: true });
}

// Called once by the shell.
export function trackScreenContext(route: () => string) {
  const track = () => {
    if (held) return;
    if (!outsideAi(document.activeElement) && document.activeElement !== document.body) return;
    const anchor = document.getSelection()?.anchorNode;
    if (anchor && !outsideAi(anchor instanceof Element ? anchor : anchor.parentElement)) return;
    setContext({ route: route(), context: collectContext(route(), true) });
  };
  document.addEventListener("selectionchange", track);
  document.addEventListener("focusin", track);
  createEffect(on(route, track));
  onCleanup(() => {
    document.removeEventListener("selectionchange", track);
    document.removeEventListener("focusin", track);
    held = false;
    setContext(null);
  });
}
