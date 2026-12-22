import { BookOpen, Box, CalendarDays, ChefHat, Heart, Library, ListChecks, Star, Sun, Users } from "lucide-solid";
import type { Icon } from "./palette";
import type { NavItem } from "./sidebar";

// The sidebar's first links. Kept out of shell.tsx, which imports every
// screen, so the app preview can draw the sidebar without them.
export const NAV: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["calendar", "Calendar", CalendarDays],
  ["tasks", "Lists", ListChecks]
];

// One link for every extension view that a collection's listing names.
export const COLLECTIONS: NavItem = { route: "collections", label: "Collections", icon: Library, heads: true };

// The icons an extension's view may name for its sidebar link.
export const VIEW_ICONS: Record<string, Icon> = { "chef-hat": ChefHat, users: Users, book: BookOpen, heart: Heart, star: Star, box: Box };
