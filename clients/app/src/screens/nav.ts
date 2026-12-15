import { CalendarDays, ListChecks, Sun } from "lucide-solid";
import type { Icon } from "./palette";

// The sidebar's first links. Kept out of shell.tsx, which imports every
// screen, so the app preview can draw the sidebar without them.
export const NAV: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["calendar", "Calendar", CalendarDays],
  ["tasks", "Lists", ListChecks]
];
