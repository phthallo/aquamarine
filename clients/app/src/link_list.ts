// How a list of links is cut down for reading: daily notes newest first and
// folded into one row when there are many, and only the first rows shown.

// Past this many daily notes, they become one row that opens.
export const DAYS_FOLD = 3;
// Rows shown before "Show N more".
export const FIRST_ROWS = 8;

export type LinkRow<T> = { kind: "item"; item: T } | { kind: "days"; items: T[] };

// The rows for `items`: everything that isn't a daily note in the order
// given, then the daily notes by date, newest first. More than DAYS_FOLD
// daily notes are one "days" row. `dateOf` gives a daily note's YYYY-MM-DD.
export function linkRows<T>(items: readonly T[], dateOf: (item: T) => string | undefined): LinkRow<T>[] {
  const rows: LinkRow<T>[] = items.filter((i) => !dateOf(i)).map((item) => ({ kind: "item", item }));
  const days = items.filter((i) => dateOf(i)).sort((a, b) => dateOf(b)!.localeCompare(dateOf(a)!));
  if (days.length > DAYS_FOLD) rows.push({ kind: "days", items: days });
  else for (const item of days) rows.push({ kind: "item", item });
  return rows;
}

// The first `first` rows and how many are left. A single row left over is
// shown rather than hidden behind "Show 1 more".
export function firstRows<T>(rows: readonly T[], all: boolean, first = FIRST_ROWS): { shown: readonly T[]; more: number } {
  if (all || rows.length <= first + 1) return { shown: rows, more: 0 };
  return { shown: rows.slice(0, first), more: rows.length - first };
}
