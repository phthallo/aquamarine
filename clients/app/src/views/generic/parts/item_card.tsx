import { Show, type JSX } from "solid-js";
import { valueText } from "../model.js";
import { FieldValue } from "./field_value";
import { Picture, type LoadPicture } from "./picture";
import { valueOf, type ViewField, type ViewItem } from "../types";

// One item as a card: its picture, its title and one more field. On a board
// (`board`) it is one of the task views' cards, with what a drag needs.
export function ItemCard(props: {
  item: ViewItem;
  subtitle: ViewField | undefined;
  tagColors: Record<string, string>;
  picture?: { field: string; load: LoadPicture } | undefined;
  board?: JSX.HTMLAttributes<HTMLDivElement> | undefined;
  onOpen: () => void;
}) {
  const value = () => (props.subtitle ? valueOf(props.item, props.subtitle.id) : null);
  const under = () => (
    <Show when={props.subtitle && valueText(props.subtitle, value())}>
      <div class="vmeta"><FieldValue field={props.subtitle!} value={value()} tagColors={props.tagColors} /></div>
    </Show>
  );
  return (
    <Show when={props.board} fallback={
      <button type="button" class={props.item.done ? "gview-card done" : "gview-card"} onClick={() => props.onOpen()}>
        <Show when={props.picture}>{(p) => <Picture item={props.item} field={p().field} load={p().load} />}</Show>
        <span class="gview-card-title">{props.item.title}</span>
        {under()}
      </button>
    }>
      <div class={props.item.done ? "vcard done" : "vcard"} tabIndex={0} data-id={props.item.id} onClick={() => props.onOpen()}
        onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) props.onOpen(); }} {...props.board}>
        <div class="vbody">
          <div class="vtitle"><span class="vtext">{props.item.title}</span></div>
          {under()}
        </div>
      </div>
    </Show>
  );
}
