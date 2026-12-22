import { titleDay } from "./format";
import { isNote } from "./page_kind";
import type { Page } from "./types";

// What the "Daily notes" folder holds: its daily notes by month ("2026-12"),
// earliest month first, and everything else. Both keep the order of `list`.
export function groupDailyNotes(list: Page[]) {
  const byMonth = new Map<string, Page[]>();
  const rest: Page[] = [];
  for (const page of list) {
    // A locked note has no title until it is opened on this device.
    if (!isNote(page) || page.template || !titleDay(page.title ?? "")) {
      rest.push(page);
      continue;
    }
    const month = page.title.trim().slice(0, 7);
    const notes = byMonth.get(month);
    if (notes) notes.push(page);
    else byMonth.set(month, [page]);
  }
  return { months: new Map([...byMonth].sort(([a], [b]) => (a < b ? -1 : 1))), rest };
}
