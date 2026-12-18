import { Index, Match, Show, Switch, type Accessor } from "solid-js";
import { Dynamic } from "solid-js/web";
import { DropdownMenuItem, DropdownMenuSeparator, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger } from "~/ui/dropdown-menu";
import { SEPARATOR, isGroup, type Action, type ActionGroup, type MenuEntry } from "./action";

function Glyph(props: { of: Action["glyph"]; slot: boolean }) {
  return (
    <Show when={props.of} fallback={<Show when={props.slot}><span class="menu-icon-slot" aria-hidden="true" /></Show>}>{(glyph) => (
      <Show when={typeof glyph() !== "string"} fallback={glyph() as string}><Dynamic component={glyph() as Exclude<Action["glyph"], string | undefined>} size={14} /></Show>
    )}</Show>
  );
}

function Item(props: { action: Action; slot: boolean }) {
  return (
    <DropdownMenuItem danger={!!props.action.danger} disabled={!!props.action.disabled} onSelect={() => props.action.run()}>
      <Glyph of={props.action.glyph} slot={props.slot} />{props.action.label}
    </DropdownMenuItem>
  );
}

function Group(props: { group: ActionGroup }) {
  return (
    <DropdownMenuSub gutter={4}>
      <DropdownMenuSubTrigger><Dynamic component={props.group.glyph} size={14} />{props.group.label}</DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <Index each={props.group.items}>{(action) => <Item action={action()} slot={false} />}</Index>
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  );
}

// A dropdown menu's rows from the registry. Rows keep their place while
// the list is rebuilt, so the highlighted row stays highlighted. `slots`
// gives an action without an icon an empty slot of an icon's width.
export function ActionMenuItems(props: { entries: Accessor<MenuEntry[]>; slots?: boolean }) {
  return (
    <Index each={props.entries()}>{(entry) => (
      <Switch>
        <Match when={entry() === SEPARATOR}><DropdownMenuSeparator /></Match>
        <Match when={isGroup(entry()) && (entry() as ActionGroup)}>{(group) => <Group group={group()} />}</Match>
        <Match when={entry() as Action}>{(action) => <Item action={action()} slot={!!props.slots} />}</Match>
      </Switch>
    )}</Index>
  );
}
