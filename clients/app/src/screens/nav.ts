import { BookOpen, Box, CalendarDays, ChefHat, Heart, ListChecks, Star, Sun, Users } from "lucide-solid";
import type { Icon } from "./palette";

// The sidebar's first links. Kept out of shell.tsx, which imports every
// screen, so the app preview can draw the sidebar without them.
export const NAV: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["calendar", "Calendar", CalendarDays],
  ["tasks", "Lists", ListChecks]
];

// The icons an extension's view may name for its sidebar link.
export const VIEW_ICONS: Record<string, Icon> = { "chef-hat": ChefHat, users: Users, book: BookOpen, heart: Heart, star: Star, box: Box };
