import type { Store } from "./store";

// "Friday 8 January", as the server writes a day on a card (moments.rs).
export function longDay(store: Store, ymd: string) {
  const at = new Date(`${ymd}T12:00:00Z`);
  const part = (options: Intl.DateTimeFormatOptions) => at.toLocaleDateString("en-GB", { ...options, timeZone: "UTC" });
  const day = `${part({ day: "numeric" })} ${part({ month: "long" })}`;
  const monthFirst = String(store.preferences.date_format ?? "").toLowerCase().startsWith("m");
  return `${part({ weekday: "long" })} ${monthFirst ? day.split(" ").reverse().join(" ") : day}`;
}
