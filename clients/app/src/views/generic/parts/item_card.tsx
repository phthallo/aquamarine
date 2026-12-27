import { For, Show, type JSX } from "solid-js";
import { Bar } from "./bar";
import { FieldValue, hasValue } from "./field_value";
import { Picture, type LoadPicture } from "./picture";
import { valueOf, type Part, type ViewField, type ViewItem } from "../types";

// What every card of a view is drawn with.
export interface CardLook {
  fields: ViewField[];
  tagColors: Record<string, string>;
  today: string;
  image?: LoadPicture | undefined;
  // The largest value of a number field in the view, for its bars.
  max: (field: string) => number;
}

// One item as a card of a gallery or a Custom view, from its layout's parts.
// `side`: its first picture stands beside the rest. `day`: the heading it is
// under. The one control is the button over the whole card, named by the title.
export function ItemCard(props: { item: ViewItem; parts: Part[]; look: CardLook; side?: boolean; day?: string | undefined; onOpen: () => void }) {
  const field = (id: string) => props.look.fields.find((f) => f.id === id);
  const shown = (p: Part): boolean => {
    if (p.part === "row") return p.parts.some(shown);
    if (p.part === "picture") return !!props.look.image;
    if (p.part === "title") return true;
    const f = field(p.field);
    const value = f && valueOf(props.item, f.id);
    return !!f && hasValue(f, value) && !(f.type === "date" && value === props.day);
  };
  // An item with nothing else to show still has its title.
  const parts = (): Part[] => (props.parts.some(shown) ? props.parts.filter(shown) : [{ part: "title" }]);
  const beside = () => (props.side ? parts().find((p) => p.part === "picture") : undefined);
  const draw = (p: Part): JSX.Element => {
    switch (p.part) {
      case "row": return <div class="gview-row"><For each={p.parts.filter(shown)}>{draw}</For></div>;
      case "picture": return <Picture item={props.item} field={p.field} shape={p.shape} load={props.look.image!} />;
      case "title": return <span class="gview-card-title" aria-hidden="true">{props.item.title}</span>;
      default: {
        const f = field(p.field)!;
        const value = () => valueOf(props.item, f.id);
        const allDay = () => f.type === "datetime" && props.day && props.item.values.all_day && f.id === "starts_at";
        return (
          <div class="gview-field">
            <Show when={p.label && f.type !== "boolean"}><span class="gview-field-name">{f.label}</span></Show>
            <Show when={p.as === "bar"}><Bar value={Number(value()) || 0} max={props.look.max(f.id)} /></Show>
            <Show when={allDay()} fallback={<FieldValue field={f} value={value()} tagColors={props.look.tagColors} today={props.look.today} day={props.day} />}>All day</Show>
          </div>
        );
      }
    }
  };
  return (
    <div class="gview-card" classList={{ done: props.item.done, "picture-side": !!beside(), "picture-end": !!beside() && parts()[0] !== beside() }} onClick={() => props.onOpen()}>
      <button type="button" class="gview-card-open" aria-label={props.item.title} />
      <Show when={beside()} fallback={<For each={parts()}>{draw}</For>}>
        {(picture) => <>{draw(picture())}<div class="gview-card-body"><For each={parts().filter((p) => p !== picture())}>{draw}</For></div></>}
      </Show>
    </div>
  );
}

// One item on a board: one of the task views' cards, with what a drag needs.
export function BoardCard(props: { item: ViewItem; subtitle: ViewField | undefined; tagColors: Record<string, string>; today: string; drag: JSX.HTMLAttributes<HTMLDivElement>; onOpen: () => void }) {
  const value = () => (props.subtitle ? valueOf(props.item, props.subtitle.id) : null);
  return (
    <div class={props.item.done ? "vcard done" : "vcard"} tabIndex={0} data-id={props.item.id} onClick={() => props.onOpen()}
      onKeyDown={(e) => { if (e.key === "Enter" && e.target === e.currentTarget) props.onOpen(); }} {...props.drag}>
      <div class="vbody">
        <div class="vtitle"><span class="vtext">{props.item.title}</span></div>
        <Show when={props.subtitle && hasValue(props.subtitle, value())}>
          <div class="vmeta"><FieldValue field={props.subtitle!} value={value()} tagColors={props.tagColors} today={props.today} /></div>
        </Show>
      </div>
    </div>
  );
}
