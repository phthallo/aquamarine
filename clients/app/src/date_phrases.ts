import { daily_notes_on, date_phrases } from "./wasm/aquamarine_wasm.js";
import { wasmLoaded } from "./wasm";
import { workspaceToday } from "./format";

// Day and time phrases in a line of text, read by the server's parser
// (crates/aquamarine-core/src/dates/phrases.rs) built as WebAssembly, so a
// note and quick capture agree on what "Friday" means. Parsed on the
// device: note text is never sent to find them. A text has none until the
// WebAssembly has loaded.

export interface DatePhrase {
  from: number;
  to: number;
  // YYYY-MM-DD, or null when the phrase names only a time.
  date: string | null;
  // HH:MM in 24 hours, or null when the phrase names only a day.
  time: string | null;
  // The end of a time range ("2-4pm"), HH:MM.
  end?: string | null;
  // The rule that named the day, which decides how sure a match is.
  day: "relative" | "today" | "weekday" | "week" | "iso" | "month_day" | null;
  // A weekday written before the date that is not the date's ("Friday 19
  // Dec" when 19 Dec is a Saturday); `date` is the written date.
  weekday_differs?: boolean;
}

// How a numeric date like 11/20 is read: the user's date format when it
// names an order, else only when one part is over 12.
export type DateOrder = "mdy" | "dmy" | null;

export function dateOrder(format: string | null | undefined): DateOrder {
  if (format === "mdy" || format === "month_day") return "mdy";
  if (format === "dmy" || format === "day_month") return "dmy";
  return null;
}

// The phrases in `text`, in order, a day and a time next to each other
// read as one. `today` is YYYY-MM-DD.
export function datePhrases(text: string, today = workspaceToday(), order: DateOrder = null): DatePhrase[] {
  if (!wasmLoaded()) return [];
  return JSON.parse(date_phrases(text, today, order ?? ""));
}

// The indexes of the `titles` that are daily notes (YYYY-MM-DD) on the date
// a search names however it is written, "december" or "14/12", as the
// server's search finds them.
export function dailyNotesOn(query: string, titles: string[], order: DateOrder = null): number[] {
  if (!wasmLoaded()) return [];
  return [...daily_notes_on(query, order ?? "", titles.map((t) => t.replace(/\n/g, " ")).join("\n"))];
}
