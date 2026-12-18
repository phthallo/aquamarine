import { Index, Match, Show, Switch, createMemo, onCleanup } from "solid-js";
import { Dynamic } from "solid-js/web";
import { Button } from "~/ui/button";
import { atMost, observeTile, useTileSize } from "~/ui/responsive";
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { ActionMenuItems } from "../actions/menu";
import { SEPARATOR, isGroup, type Action, type ActionGroup, type MenuEntry } from "../actions/action";
import { bulkActions } from "../actions/bulk";
import { useStore } from "../solid";
import { dayOf, validTimezone } from "../zone";
import type { Store } from "../store";
import type { ListSelection } from "./selection";
import "../styles/selection.css";

// The bar for a list's selection, with the actions the selected records
// take. It also hands them to the record menu, for a right-click on a
// selected row.
export default function ListSelectionBar(props: { list: ListSelection; store: Store }) {
  const store = useStore(props.store);
  const entries = createMemo(() => {
    const s = store();
    const tz = validTimezone(s.pref("timezone"));
    return bulkActions({
      store: props.store,
      refs: props.list.refs(),
      today: s.today?.date ?? dayOf(new Date(), tz),
      tz,
      weekStart: s.pref("week_start") || undefined,
      done: () => props.list.clear()
    });
  });
  props.list.setMenu(entries);
  onCleanup(() => props.list.setMenu(null));
  return <SelectionBar count={props.list.count()} entries={entries()} onDone={() => props.list.clear()} />;
}

// The actions for what a list has selected, along the foot of the list:
// how many, one button per action from the registry (a menu for "Move to",
// "Tag" and "Set date"), and Done. Labels give way to icons in a narrow
// bar: the bar is its own tile, as the sidebar has none.
export function SelectionBar(props: { count: number; entries: MenuEntry[]; onDone: () => void }) {
  const entries = createMemo(() => props.entries.filter((e): e is Action | ActionGroup => e !== SEPARATOR && (!isGroup(e) || e.items.length > 0)));
  let bar: HTMLDivElement | undefined;
  // Measured on the bar, so every button folds together; a menu trigger's
  // own ref is taken by the menu.
  const size = useTileSize(() => bar);
  const narrow = () => atMost(size(), "medium");
  const glyph = (g: Action["glyph"]) => (g && typeof g !== "string" ? <Dynamic component={g} size={14} aria-hidden="true" /> : null);
  const look = (label: string) => ({ "aria-label": narrow() ? label : undefined, title: narrow() ? label : undefined });
  return (
    <div class="sel-bar" role="toolbar" aria-label="Selected" ref={(el) => { bar = el; onCleanup(observeTile(el)); }}>
      <span class="sel-count" role="status">{props.count} selected</span>
      <div class="sel-actions">
        <Index each={entries()}>{(entry) => (
          <Switch>
            <Match when={isGroup(entry()) && (entry() as ActionGroup)}>{(group) => (
              <DropdownMenu>
                <DropdownMenuTrigger as={Button} variant="outline" size="sm" class="adaptive-btn" classList={{ "icon-only": narrow() }} {...look(group().label)}>
                  {glyph(group().glyph)}<Show when={!narrow()}><span>{group().label}</span></Show>
                </DropdownMenuTrigger>
                <DropdownMenuContent class="sel-menu">
                  <ActionMenuItems entries={() => group().items} />
                </DropdownMenuContent>
              </DropdownMenu>
            )}</Match>
            <Match when={!isGroup(entry()) && (entry() as Action)}>{(action) => (
              <Button variant={action().danger ? "danger-quiet" : "outline"} size="sm" class="adaptive-btn" classList={{ "icon-only": narrow() }} {...look(action().label)} disabled={!!action().disabled} onClick={() => action().run()}>
                {glyph(action().glyph)}<Show when={!narrow()}><span>{action().label}</span></Show>
              </Button>
            )}</Match>
          </Switch>
        )}</Index>
        <Button variant="ghost" size="sm" class="sel-done" onClick={() => props.onDone()}>Done</Button>
      </div>
    </div>
  );
}
