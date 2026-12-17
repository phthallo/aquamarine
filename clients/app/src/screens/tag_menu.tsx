import { createResource, onCleanup, onMount, Show } from "solid-js";
import type { Store } from "../store";
import { useStore } from "../solid";
import { attempt } from "../notify";
import { ColorSwatches } from "~/ui/color-swatches";
import { Popover, PopoverContent } from "~/ui/popover";
import { TAG_COLORS } from "./settings/tags";

// Opened by right-clicking a tag chip anywhere in the app, below the click
// point. `within` is the dialog the chip sits in, if any: the menu mounts
// there, so the dialog treats it as its own content.
export function TagMenu(props: { store: Store; name: string; x: number; y: number; within: Element | null; onOpen: () => void; onClose: () => void }) {
  const store = useStore(props.store);
  let el!: HTMLDivElement;
  // A tag only exists on the server once something carries it.
  const [tag] = createResource(() => props.store.api.tagUses().then((all) => all.find((t) => t.name === props.name)).catch(() => undefined));
  const point = { x: props.x, y: props.y, width: 0, height: 0 };
  // The popover places itself at `point`; it needs an anchor element too, and
  // a press on the anchor does not close it, so that is a detached element.
  const anchor = document.createElement("span");
  // A phone keyboard changes only the window's height, which keeps it open.
  onMount(() => {
    const close = () => props.onClose();
    const width = window.innerWidth;
    const resize = () => { if (window.innerWidth !== width) close(); };
    document.addEventListener("scroll", close, true);
    window.addEventListener("blur", close);
    window.addEventListener("resize", resize);
    onCleanup(() => {
      document.removeEventListener("scroll", close, true);
      window.removeEventListener("blur", close);
      window.removeEventListener("resize", resize);
    });
  });
  // The kit popover leaves every press inside a modal dialog to the dialog,
  // so a press elsewhere in the dialog the menu sits in closes it here.
  onMount(() => {
    const within = props.within;
    if (!within) return;
    const press = (e: Event) => { if (!el.contains(e.target as Node)) props.onClose(); };
    within.addEventListener("pointerdown", press);
    onCleanup(() => within.removeEventListener("pointerdown", press));
  });

  const recolor = (color: string) => {
    const t = tag();
    if (!t) return;
    attempt(async () => {
      const next = await props.store.api.updateTag(t.id, { color });
      props.store.setTagColor(next.name, next.color);
    });
  };

  return (
    <Popover
      open
      onOpenChange={(open) => { if (!open) props.onClose(); }}
      anchorRef={() => anchor}
      getAnchorRect={() => point}
      placement="bottom-start"
      gutter={0}
    >
      {/* A colour picked here is saved at once, so its change event must not
          reach an editor this menu is mounted in and count as an unsaved edit. */}
      <PopoverContent
        ref={el}
        mount={props.within ?? undefined}
        class="tag-menu"
        trapFocus
        aria-label={`#${props.name}`}
        onChange={(e: Event) => e.stopPropagation()}
        onOpenAutoFocus={(e: Event) => { e.preventDefault(); el.querySelector<HTMLElement>(".open")?.focus({ preventScroll: true }); }}
      >
        <button type="button" class="open" onClick={props.onOpen}>Open #{props.name}</button>
        <Show when={tag()} fallback={<div class="hint">{tag.loading ? "Loading" : store().offline ? "Colouring a tag needs a connection." : "Save something with this tag to colour it."}</div>}>
          <ColorSwatches colors={TAG_COLORS} value={store().tagColors[props.name] || "gray"} label={`Colour of #${props.name}`} onChange={recolor} />
        </Show>
      </PopoverContent>
    </Popover>
  );
}
