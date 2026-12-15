import { createSignal, onCleanup, type Accessor, type JSX } from "solid-js";
import { render } from "solid-js/web";

// The store still signals changes as one event. A component calls the
// accessor from `useStore` inside its computations to run them again on
// every change, until the store itself is made of fine-grained signals.
// `events` adds others to hear, such as the store's QUIET_CHANGE for a
// view of the outbox count.
export function useStore<T extends EventTarget>(store: T, events: string[] = []): Accessor<T> {
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((v) => v + 1);
  for (const name of ["change", ...events]) store.addEventListener(name, bump);
  onCleanup(() => { for (const name of ["change", ...events]) store.removeEventListener(name, bump); });
  return () => {
    version();
    return store;
  };
}

// The current time, updated every 30 seconds, for clock times shown at
// minute precision.
export function useNow(): Accessor<number> {
  const [now, setNow] = createSignal(Date.now());
  const timer = setInterval(() => setNow(Date.now()), 30_000);
  onCleanup(() => clearInterval(timer));
  return now;
}

// Mounts a Solid component under the contract the shell still expects of
// a screen: an element, an update it may call, and a dispose.
export function mountScreen(view: () => JSX.Element, className = "page"): { el: HTMLElement; update: () => void; dispose: () => void } {
  const el = document.createElement("div");
  el.className = className;
  const dispose = render(view, el);
  return { el, update: () => {}, dispose };
}
