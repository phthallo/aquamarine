import { Show, createResource } from "solid-js";
import type { ViewItem } from "../types";

export type LoadPicture = (item: ViewItem, field: string) => Promise<string | null>;

// An item's picture from an image field, or its title on a plain surface of
// the same shape when it has none.
export function Picture(props: { item: ViewItem; field: string; shape: "wide" | "square" | "tall"; load: LoadPicture }) {
  const [src, { mutate }] = createResource(() => props.item.values[props.field], () => props.load(props.item, props.field).catch(() => null));
  const none = () => !props.item.values[props.field] || (src.state === "ready" && !src());
  return (
    <Show when={!none() && src()} fallback={<span class="gview-picture" classList={{ "no-picture": none() }} data-shape={props.shape} aria-hidden="true">{none() && <span>{props.item.title}</span>}</span>}>
      <img class="gview-picture" data-shape={props.shape} src={src()!} alt="" loading="lazy" onError={() => mutate(null)} />
    </Show>
  );
}
