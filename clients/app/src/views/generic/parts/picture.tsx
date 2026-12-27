import { Show, createResource } from "solid-js";
import type { ViewItem } from "../types";

export type LoadPicture = (item: ViewItem, field: string) => Promise<string | null>;

// An item's picture from an image field.
export function Picture(props: { item: ViewItem; field: string; load: LoadPicture }) {
  const [src] = createResource(() => props.item.values[props.field], () => props.load(props.item, props.field).catch(() => null));
  return <Show when={src()} fallback={<span class="gview-picture" aria-hidden="true" />}><img class="gview-picture" src={src()!} alt="" loading="lazy" /></Show>;
}
