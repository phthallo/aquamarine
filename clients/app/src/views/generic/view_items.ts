import { kept } from "../../kept";
import type { ViewField } from "./types";
import type { ViewGroup } from "./model.js";
import { toInput } from "../../zone";
import { workspaceZone } from "../../format";

// The saved views' helpers that ui.crud does not need, kept out of
// model.js so they load with the views and not at startup.

type Get<T> = (item: T, id: string) => unknown;

// The fields a board can group by and a chart can count into bars.
export function groupable(fields: ViewField[]) {
  return fields.filter((f) => ["choice", "choices", "boolean", "tags", "list", "text"].includes(f.type));
}

// The fields that place an item on a day.
export function dated(fields: ViewField[]) {
  return fields.filter((f) => f.type === "date" || f.type === "datetime");
}

// A date-time value as "2026-12-10T09:30" on the workspace's clock, one
// without an offset as it was written; blank when it is not one.
export const stampOf = (value: string) => toInput(new Date(value), /(?:z|[+-]\d{2}:?\d{2})$/i.test(value) ? workspaceZone() : undefined);

// The day, YYYY-MM-DD, a date or date-time value falls on, in the
// workspace's zone for a date-time; null when it is not one.
export function dayOfValue(value: unknown): string | null {
  if (typeof value !== "string" || !value) return null;
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) return value;
  return stampOf(value).slice(0, 10) || null;
}

// The items a view of notes or records keeps: those with its tag, and with
// the value picked for each field. A checkbox never set counts as off.
export function filterItems<T extends { values: Record<string, unknown> }>(items: T[], filter: Record<string, string> | undefined): T[] {
  const picked = Object.entries(filter ?? {}).filter(([, value]) => value);
  if (!picked.length) return items;
  return items.filter(({ values }) => picked.every(([id, value]) => {
    if (id === "tag") return Array.isArray(values.tags) && values.tags.includes(value);
    const has = values[id];
    if (value === "false" && has == null) return true;
    const wanted = kept(value);
    return Array.isArray(has) ? has.map(String).includes(wanted) : String(has ?? "") === wanted;
  }));
}

// Items by the day `field` puts them on, in day order; items without one
// are left out.
export function itemsByDay<T>(items: T[], field: ViewField, get: Get<T>): Map<string, T[]> {
  const days = new Map<string, T[]>();
  for (const item of items) {
    const day = dayOfValue(get(item, field.id));
    if (!day) continue;
    if (!days.has(day)) days.set(day, []);
    days.get(day)!.push(item);
  }
  return new Map([...days.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
}

// A chart's bars: one per group, the number of items in it, or with a
// number field `measure` the sum of that field.
export function chartRows<T>(groups: ViewGroup<T>[], measure: ViewField | null | undefined, get: Get<T>) {
  return groups.map((g) => {
    let value = g.items.length;
    if (measure) {
      value = 0;
      for (const item of g.items) {
        const n = Number(get(item, measure.id));
        if (Number.isFinite(n)) value += n;
      }
    }
    return { key: g.key, label: g.label, value };
  });
}

// Items in `field`'s order, those without a value last whichever way.
export function sortItems<T>(items: T[], field: ViewField, get: Get<T>, desc = false): T[] {
  const value = (item: T): string | number | null => {
    const v = get(item, field.id);
    if (v == null || v === "" || (Array.isArray(v) && !v.length)) return null;
    if (field.type === "number") return Number(v);
    if (field.type === "boolean") return v ? 1 : 0;
    return Array.isArray(v) ? v.join(", ").toLowerCase() : String(v).toLowerCase();
  };
  const keyed = items.map((item, i) => ({ item, i, v: value(item) }));
  keyed.sort((a, b) => {
    if (a.v == null || b.v == null) return a.v == null && b.v == null ? a.i - b.i : a.v == null ? 1 : -1;
    const by = a.v < b.v ? -1 : a.v > b.v ? 1 : 0;
    return (desc ? -by : by) || a.i - b.i;
  });
  return keyed.map((k) => k.item);
}
