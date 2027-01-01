import { For, Show } from "solid-js";
import { Check } from "lucide-solid";
import { dayLabel, isoDate, workspaceTimeOfDay } from "../../../format";
import { tagChipClass } from "../../task_day";
import { valueText } from "../model.js";
import { dayOfValue } from "../view_items";
import type { ViewField } from "../types";

// A value as one line of text: days as "Mon 21 Dec", others as they are.
// Under the heading of its own `day`, a date-time is only its time.
function display(field: ViewField, value: unknown, today = isoDate(new Date()), under?: string) {
  if ((field.type === "date" || field.type === "datetime") && typeof value === "string") {
    const day = dayOfValue(value);
    if (!day) return "";
    if (field.type === "date") return dayLabel(day, today);
    const at = new Date(value);
    const time = workspaceTimeOfDay(`${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`);
    return day === under ? time : `${dayLabel(day, today)} ${time}`;
  }
  return valueText(field, value);
}

// Whether there is something to draw. On a card a box that isn't ticked says
// nothing.
export const hasValue = (field: ViewField, value: unknown) => (field.type === "boolean" ? !!value : !!valueText(field, value));

const isLate = (field: ViewField, value: unknown, today = isoDate(new Date())) => {
  const day = field.due && dayOfValue(value);
  return !!day && day < today;
};

// One field's value: tags, lists and choices as chips, a ticked box as a check
// with the field's name, others as text. In a table's `cell`, whose column has
// the name, only tags are chips.
export function FieldValue(props: { field: ViewField; value: unknown; tagColors: Record<string, string>; today?: string | undefined; day?: string | undefined; cell?: boolean }) {
  const chips = () => props.field.type === "tags" || (!props.cell && (props.field.type === "list" || props.field.type === "choices"));
  return (
    <Show when={chips()} fallback={
      <Show when={props.field.type === "boolean" && !props.cell} fallback={
        <Show when={isLate(props.field, props.value, props.today)} fallback={display(props.field, props.value, props.today, props.day)}>
          <span class="late">{display(props.field, props.value, props.today, props.day)}, late</span>
        </Show>
      }>
        <Check size={12} aria-hidden="true" />{props.field.label}
      </Show>
    }>
      <For each={props.value ? [props.value as string | string[]].flat() : []}>{(t) => <span class={props.field.type === "tags" ? tagChipClass(props.tagColors[t]) : "chip"}>{valueText(props.field, [t])}</span>}</For>
    </Show>
  );
}
