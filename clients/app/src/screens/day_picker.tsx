import { createSignal, Show } from "solid-js";
import type { Store } from "../store";
import type { Task } from "../types";
import type { MenuAt } from "../menu_target";
import { giveDay } from "../actions/record";
import { isClosed } from "../task_status";
import { todayOf } from "../needs_keys";
import { taskDay } from "../views/task_day";
import { Button } from "~/ui/button";
import { Popover, PopoverContent } from "~/ui/popover";
import { DateInput } from "./when_field";

// What "Pick a day" was chosen on: the task as it is now, where its menu was,
// and how the focus goes back to its row.
export interface DayPick { at: MenuAt; task: () => Task | undefined; returnFocus: (e: Event) => void }

// "Pick a day" of a task's menu, where the menu was: a date and "Move".
export function DayPicker(props: { store: Store; pick: DayPick; onClose: () => void }) {
  const { at, task: now, returnFocus } = props.pick;
  const opened = now();
  const [day, setDay] = createSignal((opened && taskDay(opened, props.store.timezone)) || todayOf(props.store));
  const point = { x: at.x, y: at.y, width: 0, height: 0 };
  const anchor = document.createElement("span");
  let form!: HTMLFormElement;
  function move() {
    const task = now();
    props.onClose();
    if (task && !isClosed(task) && taskDay(task, props.store.timezone) !== day()) void giveDay(props.store, task, day());
  }
  return (
    <Popover open onOpenChange={(open) => { if (!open) props.onClose(); }} anchorRef={() => anchor} getAnchorRect={() => point} placement="bottom-start" gutter={0}>
      <PopoverContent mount={at.within ?? undefined} trapFocus aria-label="Pick a day" onCloseAutoFocus={returnFocus}
        onChange={(e: Event) => e.stopPropagation()}
        onOpenAutoFocus={(e: Event) => { e.preventDefault(); form.querySelector("input")?.focus({ preventScroll: true }); }}>
        <form ref={form} class="flex flex-wrap items-center gap-2 [&_input]:min-w-0 [&_input]:flex-1" onSubmit={(e) => { e.preventDefault(); e.stopPropagation(); move(); }}>
          <Show when={opened?.title}><b class="w-full truncate">{opened!.title}</b></Show>
          <DateInput id="pick-a-day" label="Day" value={day()} onPick={setDay} />
          <Button type="submit" variant="outline" size="sm">Move</Button>
        </form>
      </PopoverContent>
    </Popover>
  );
}
