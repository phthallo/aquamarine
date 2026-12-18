import { Puzzle } from "lucide-solid";
import { attempt } from "../notify";
import { hostFor } from "../extensions/hosts";
import type { PaletteItem } from "../screens/palette";
import type { Action, Icon } from "./action";

export function extensionSettingsRoute(extensionId: string) {
  return `settings/extensions/${encodeURIComponent(extensionId)}`;
}

// On the right-click menu of anything an extension added.
export function extensionSettings(extensionId: string, go: (path: string) => void): Action & { glyph: Icon } {
  return { label: "Extension settings", glyph: Puzzle, run: () => go(extensionSettingsRoute(extensionId)) };
}

// The commands the running extensions registered, for the palette.
export function extensionCommands(store: object): PaletteItem[] {
  return (hostFor(store)?.commands() || []).map((c) => ({
    label: `${c.extensionName}: ${c.name}`, kind: "Extension", glyph: Puzzle, run: () => attempt(() => hostFor(store)!.runCommand(c.extensionId, c.id))
  }));
}
