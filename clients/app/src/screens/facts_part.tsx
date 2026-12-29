// The list of facts from notes (facts_list.tsx) in the app's own screens.
import { createEffect, createMemo, on,onCleanup } from "solid-js";
import { factList } from "../facts_list";
import { drawNode } from "../extensions/frame_suggest.js";
import type { Store } from "../store";
import { useStore } from "../solid";
import "../styles/facts.css";

export default function FactsPart(props: { store: Store; of: string; fold?: boolean; go?: (route: string) => void }) {
  const store = useStore(props.store);
  let root!: HTMLDivElement;
  const button = (name: string) => [...root.querySelectorAll<HTMLElement>("[data-part]")].find((b) => b.dataset.part === name);
  const focusOn = (names: string[]) => names.map(button).find((b) => b?.checkVisibility?.() !== false && b)?.focus({ preventScroll: true });
  const draw = (focus?: string[]) => {
    const open = [...root.querySelectorAll("details")].map((d) => d.open);
    const had = root.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset.part : undefined;
    root.replaceChildren(...(list.tree() ?? []).map((node) => drawNode(document, node, press)));
    root.querySelectorAll("details").forEach((d, i) => { d.open = open[i] ?? false; });
    if (focus || had) focusOn([...(focus ?? []), ...(had ? [had] : [])]);
  };
  const list = factList(props.store, props.of, props.fold ? null : "h3", (route) => (props.go ? props.go(route) : (location.hash = `#/${route}`)), draw);
  function press(name: string, from: HTMLElement) {
    const box = from.getBoundingClientRect();
    const focus = list.press(name, { x: box.right, y: box.bottom, within: from.closest<HTMLElement>("[role=dialog]"), back: () => button(name)?.focus({ preventScroll: true }) });
    if (name.startsWith("fact-more")) draw(focus);
  }
  createEffect(on(createMemo(() => store().offline), (offline) => { if (!offline) void list.read(); draw(); }));
  onCleanup(list.end);
  return <div ref={root} />;
}
