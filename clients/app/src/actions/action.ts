import type { Component } from "solid-js";
import type { LucideProps } from "lucide-solid";

export type Icon = Component<LucideProps>;

// Something a person can run from the palette or a menu: an app action, a
// screen's own action, a record's action or an extension's command.
export interface Action {
  label: string;
  // A page's own emoji, or an icon component. Menus leave an empty slot of
  // the same width when there is none.
  glyph?: string | Icon | undefined;
  run: () => void;
  // The shortcut that does the same, written with "Mod" for Ctrl or Cmd.
  keys?: string | undefined;
  // Other words that find it in the palette.
  aliases?: string[];
  danger?: boolean | undefined;
  disabled?: boolean | undefined;
  // Why it is disabled, after the label.
  why?: string | undefined;
}

// A submenu of actions, such as "Convert to".
export interface ActionGroup {
  label: string;
  glyph: Icon;
  items: Action[];
}

export const SEPARATOR = "separator";

// One row of a menu, top to bottom.
export type MenuEntry = Action | ActionGroup | typeof SEPARATOR;

export const isGroup = (entry: MenuEntry): entry is ActionGroup => typeof entry === "object" && "items" in entry;
