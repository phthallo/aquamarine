import { ArrowRightLeft, Copy } from "lucide-solid";
import type { ConvertMode, RecordKind } from "../convert";
import type { ActionGroup } from "./action";

const KINDS: [RecordKind, string][] = [["task", "Task"], ["event", "Event"], ["note", "Note"]];

// "Convert to" and "Copy as" in a record's ⋯ menu, each with the two other
// kinds. `convert` false offers Copy alone, for a record this device can't
// remove or make again; such a record can also be copied as its own kind,
// to get one that can be edited.
export function convertActions(from: RecordKind, convert: boolean, onPick: (to: RecordKind, mode: ConvertMode) => void): ActionGroup[] {
  const group = (mode: ConvertMode, glyph: ActionGroup["glyph"], label: string): ActionGroup => ({
    label,
    glyph,
    items: KINDS.filter(([kind]) => kind !== from || (mode === "copy" && !convert)).map(([kind, name]) => ({ label: name, run: () => onPick(kind, mode) }))
  });
  return [...(convert ? [group("convert", ArrowRightLeft, "Convert to")] : []), group("copy", Copy, "Copy as")];
}
