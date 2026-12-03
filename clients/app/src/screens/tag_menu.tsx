import { createResource, createSignal, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import type { Store } from "../store";
import { useStore } from "../solid";
import { attempt } from "../notify";
import { ColorSwatches } from "~/ui/color-swatches";
import { TAG_COLORS } from "./settings/tags";

const WIDTH = 220;
const HEIGHT = 96;

// Opened by right-clicking a tag chip anywhere in the app. `within` is the
// dialog the chip sits in, if any.
export function TagMenu(props: { store: Store; name: string; x: number; y: number; within: Element | null; onOpen: () => void; onClose: () => void }) {
  const store = useStore(props.store);
  let el!: HTMLDivElement;
  // A tag only exists on the server once something carries it.
  const [tag] = createResource(() => props.store.api.tagUses().then((all) => all.find((t) => t.name === props.name)).catch(() => undefined));
  // Inside a dialog the menu stays within the dialog, which clips overflow.
  const bounds = props.within?.getBoundingClientRect() ?? new DOMRect(0, 0, window.innerWidth, window.innerHeight);
  const want = {
    x: Math.max(bounds.left + 8, Math.min(props.x, bounds.right - WIDTH - 8)),
    y: Math.max(bounds.top + 8, Math.min(props.y, bounds.bottom - HEIGHT - 8))
  };
  // A dialog can be the containing block of a fixed element (transform,
  // filter, contain), so the first placement is measured and corrected.
  const [pos, setPos] = createSignal(want);

  const recolor = (color: string) => {
    const t = tag();
    if (!t) return;
    attempt(async () => {
      const next = await props.store.api.updateTag(t.id, { color });
      props.store.setTagColor(next.name, next.color);
    });
  };

  const outside = (e: PointerEvent) => { if (!el.contains(e.target as Node)) props.onClose(); };
  // Escape closes only the menu, not a dialog behind it.
  const key = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); props.onClose(); } };
  onMount(() => {
    document.addEventListener("pointerdown", outside, true);
    document.addEventListener("keydown", key, true);
    window.addEventListener("blur", props.onClose);
    window.addEventListener("resize", props.onClose);
    document.addEventListener("scroll", props.onClose, true);
    const r = el.getBoundingClientRect();
    setPos({ x: want.x * 2 - r.left, y: want.y * 2 - r.top });
    el.querySelector<HTMLElement>(".open")?.focus({ preventScroll: true });
  });
  onCleanup(() => {
    document.removeEventListener("pointerdown", outside, true);
    document.removeEventListener("keydown", key, true);
    window.removeEventListener("blur", props.onClose);
    window.removeEventListener("resize", props.onClose);
    document.removeEventListener("scroll", props.onClose, true);
  });

  return (
    <Portal mount={props.within || document.body}>
      {/* A colour picked here is saved at once, so its change event must not
          reach an editor this menu is mounted in and count as an unsaved edit. */}
      <div ref={el} class="tag-menu" role="dialog" aria-label={`#${props.name}`} onChange={(e) => e.stopPropagation()} style={{ left: `${pos().x}px`, top: `${pos().y}px`, width: `${WIDTH}px` }}>
        <button type="button" class="open" onClick={props.onOpen}>Open #{props.name}</button>
        <Show when={tag()} fallback={<div class="hint">{tag.loading ? "Loading" : store().offline ? "Colouring a tag needs the server." : "Save something with this tag to colour it."}</div>}>
          <ColorSwatches colors={TAG_COLORS} value={store().tagColors[props.name] || "gray"} label={`Colour of #${props.name}`} onChange={recolor} />
        </Show>
      </div>
    </Portal>
  );
}
