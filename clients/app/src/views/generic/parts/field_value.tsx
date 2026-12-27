import { For, Show } from "solid-js";
import { dayLabel, isoDate } from "../../../format";
import { tagChipClass } from "../../task_day";
import { valueText } from "../model.js";
import { dayOfValue } from "../view_items";
import type { ViewField } from "../types";

// A value as one line of text: days as "Mon 21 Dec", others as they are.
function display(field: ViewField, value: unknown, today = isoDate(new Date())) {
  if ((field.type === "date" || field.type === "datetime") && typeof value === "string") {
    const day = dayOfValue(value);
    if (!day) return "";
    if (field.type === "date") return dayLabel(day, today);
    const at = new Date(value);
    return `${dayLabel(day, today)} ${String(at.getHours()).padStart(2, "0")}:${String(at.getMinutes()).padStart(2, "0")}`;
  }
  return valueText(field, value);
}

// One field's value: tags, lists and choices as chips, others as text. In a
// table's `cell` only tags are chips.
export function FieldValue(props: { field: ViewField; value: unknown; tagColors: Record<string, string>; today?: string | undefined; cell?: boolean }) {
  const chips = () => props.field.type === "tags" || (!props.cell && (props.field.type === "list" || props.field.type === "choices"));
  return (
    <Show when={chips()} fallback={display(props.field, props.value, props.today)}>
      <For each={(props.value as string[]) || []}>{(t) => <span class={props.field.type === "tags" ? tagChipClass(props.tagColors[t]) : "chip"}>{valueText(props.field, [t])}</span>}</For>
    </Show>
  );
}
