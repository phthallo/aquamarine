import { For, Show } from "solid-js";
import { Button } from "~/ui/button";
import { useStore } from "../solid";
import type { Store } from "../store";

// The names of the pictures sent with a past message. Each opens its file. One
// that was deleted, or that this device can't open, is left out.
export function PictureLinks(props: { store: Store; ids: string[] }) {
  const store = useStore(props.store);
  const names = () => { const files = store().attachments.list(); return props.ids.flatMap((id) => files.find((f) => f.id === id)?.name ?? []); };
  const open = (name: string) => void import("./file_view").then((m) => m.openFile(props.store, name, { page: (id) => { location.hash = `#/page/${id}`; } }));
  return (
    <Show when={names().length}>
      <p class="muted text-right"><For each={names()}>{(name, i) => <>{i() ? ", " : ""}<Button variant="link" size="sm" class="h-auto p-0" onClick={() => open(name)}>{name}</Button></>}</For></p>
    </Show>
  );
}
