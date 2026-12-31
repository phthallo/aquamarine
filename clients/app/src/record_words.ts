// What the fields of a record say in plain words.
import { fmtDayMonth, titleDay } from "./format";

// A day as "12 Apr 1990", or "12 Apr" for one without a year (`--04-12`).
function day(text: string) {
  const [, month, date] = /^--(\d{2})-(\d{2})$/.exec(text) ?? [];
  if (month) return fmtDayMonth(new Date(2000, Number(month) - 1, Number(date)), "day_month");
  const at = titleDay(text);
  if (!at) return null;
  // The numeric formats already carry the year.
  const said = fmtDayMonth(at), year = String(at.getFullYear());
  return said.includes(year) ? said : `${said} ${year}`;
}

// A value on one line. A link to one of `names`, by its id, reads as that name.
export function words(value: unknown, names?: Map<string, string>): string {
  if (typeof value === "boolean") return value ? "Yes" : "No";
  if (typeof value === "string") {
    const text = value.trim();
    return names?.get(text.slice(-36)) ?? day(text) ?? text.replace(/\s+/g, " ");
  }
  if (Array.isArray(value)) return value.map((item) => words(item, names)).filter(Boolean).join(", ");
  if (value && typeof value === "object") {
    const { type: _type, network: _network, yearly: _yearly, ...said } = value as Record<string, unknown>;
    return Object.values(said).map((part) => words(part, names)).filter(Boolean).join(" ");
  }
  return value == null ? "" : String(value);
}

// The value of `field`, where that says more than the value alone.
export const wordsOf = (field: string, value: unknown, names?: Map<string, string>) => (field === "stay_in_touch_days" && value ? `${String(value)} days`
  : field === "color" ? words(value).replace(/^./, (c) => c.toUpperCase()) : words(value, names));
