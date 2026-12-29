import {
  BookOpen, Box, CalendarDays, ChefHat, CreditCard, GraduationCap, Heart, Hourglass, Library, ListChecks, MapPin, MessageSquare, Palette, Puzzle, Quote,
  Star, Sun, Target, Users
} from "lucide-solid";
import type { Icon } from "./palette";
import type { NavItem } from "./sidebar";

// The sidebar's first links. Kept out of shell.tsx, which imports every
// screen, so the app preview can draw the sidebar without them.
export const NAV: [string, string, Icon][] = [
  ["today", "Today", Sun],
  ["calendar", "Calendar", CalendarDays],
  ["tasks", "Lists", ListChecks],
  ["channels", "Channels", MessageSquare]
];

// One link for every extension view that a collection's listing names.
export const COLLECTIONS: NavItem & { icon: Icon } = { route: "collections", label: "Collections", icon: Library, heads: true };

// The icons an extension may name for a view and for a collection's listing.
export const VIEW_ICONS: Record<string, Icon> = {
  book: BookOpen, box: Box, "chef-hat": ChefHat, "credit-card": CreditCard, "graduation-cap": GraduationCap, heart: Heart,
  hourglass: Hourglass, "map-pin": MapPin, palette: Palette, quote: Quote, star: Star, target: Target, users: Users
};

export const viewIcon = (name: string): Icon => (Object.hasOwn(VIEW_ICONS, name) ? VIEW_ICONS[name]! : Puzzle);
