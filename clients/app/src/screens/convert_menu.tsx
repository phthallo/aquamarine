import { For, Show } from "solid-js";
import { DropdownMenuItem, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "~/ui/dropdown-menu";
import type { ConvertMode, RecordKind } from "../convert";

const KINDS: [RecordKind, string][] = [["task", "Task"], ["event", "Event"], ["note", "Note"]];

// "Convert to" and "Copy as" in a record's ⋯ menu, each with the two other
// kinds. `convert` false offers Copy alone, for a record this device can't
// remove or make again; such a record can also be copied as its own kind,
// to get one that can be edited.
export function ConvertItems(props: { from: RecordKind; convert: boolean; onPick: (to: RecordKind, mode: ConvertMode) => void }) {
  const kinds = (mode: ConvertMode) => KINDS.filter(([kind]) => kind !== props.from || (mode === "copy" && !props.convert));
  const sub = (mode: ConvertMode, label: string) => (
    <DropdownMenuSub overlap gutter={4}>
      <DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <For each={kinds(mode)}>{([kind, name]) => <DropdownMenuItem onSelect={() => props.onPick(kind, mode)}>{name}</DropdownMenuItem>}</For>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
  return (
    <>
      <Show when={props.convert}>{sub("convert", "Convert to")}</Show>
      {sub("copy", "Copy as")}
    </>
  );
}
