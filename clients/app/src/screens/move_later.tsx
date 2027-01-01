import { createMemo, createSignal, For, onCleanup, onMount, Show } from "solid-js";
import { ClockArrowDown } from "lucide-solid";
import { retimed } from "../event_moves";
import { fmtMinutes } from "../format";
import { laterItems, type LaterItem } from "../later_items";
import { attempt, notice, together, undoable, undoNote, type Step } from "../notify";
import { seriesChange } from "../recurrence";
import { useNow, useStore } from "../solid";
import { SWITCHED, type Store } from "../store";
import { Button } from "../ui/button";
import type { Action } from "../ui/overflow-menu";
import { Popover, PopoverContent } from "../ui/popover";
import { NARROW, useMedia } from "../ui/responsive";
import { Segmented } from "../ui/segmented";
import { Sheet } from "../ui/sheet";
import { wasmLoaded, wasmReady } from "../wasm";
import "../styles/move_later.css";

const LENGTHS = [15, 30, 60];
const TITLE = "Move later";

// One item `minutes` later, and how to take that back. Only the day shown of
// what repeats moves.
async function moveItem(store: Store, { at, task, event }: LaterItem, minutes: number): Promise<Step | undefined> {
  const later = (from: number) => new Date(from + minutes * 60_000).toISOString();
  if (task) {
    return undoable(store, task, { scheduled_at: later(at) }, (fields) =>
      store.updateTask(store.serverId(task.id), { ...fields, ...(task.recurrence && { this_one_only: true }) }));
  }
  const times = { starts_at: later(at), ends_at: later(Date.parse(event!.ends_at) || at) };
  return retimed(store, event!.id, event!.recurrence ? seriesChange(event!, times, "one", store.timezone) : { update: times });
}

// Moves the items of `keys` from the times they have by now, which another
// device may have changed.
function moveAll(store: Store, keys: ReadonlySet<string>, minutes: number) {
  return attempt(async () => {
    const problem = await store.writeBlocked("calendar_events");
    if (problem === SWITCHED) throw new Error(`Not moved. ${problem}`);
    if (!wasmLoaded()) await wasmReady;
    const steps: Step[] = [];
    for (const item of laterItems(store, Date.now())) {
      const step = keys.has(item.key) && item.moves(minutes) && await moveItem(store, item, minutes);
      if (step) steps.push(step);
    }
    const text = (n: number) => `Moved ${n} by ${fmtMinutes(minutes)}`;
    if (!steps.length) return notice({ text: "Nothing left to move." });
    const { undo, redo } = together(steps, text, "item");
    undoNote(text(steps.length), undo, redo);
  });
}

// The item in Today's menu, while anything can move by the shortest length.
// `open` takes the menu's button, which has the focus again when this runs.
export const moveLaterAction = (store: Store, now: number, open: (button: HTMLElement) => void): Action[] =>
  (laterItems(store, now).some((i) => i.moves(LENGTHS[0]!)) ? [{
    label: TITLE, icon: ClockArrowDown, collapse: "full",
    run: () => open(document.activeElement?.closest("button") ?? document.querySelector<HTMLElement>(".tl-head .overflow-more")!)
  }] : []);

// What is still to come today, with its time now and the one it would get.
export function MoveLater(props: { store: Store; anchor: HTMLElement; onClose: () => void }) {
  const store = useStore(props.store);
  const now = useNow();
  const narrow = useMedia(NARROW);
  const [minutes, setMinutes] = createSignal(30);
  const [off, setOff] = createSignal<ReadonlySet<string>>(new Set());
  const items = createMemo(() => laterItems(store(), now()));
  const keys = createMemo(() => items().map((i) => i.key));
  const picked = () => items().filter((i) => i.moves(minutes()) && !off().has(i.key));
  const clock = (ms: number) => store().clock(new Date(ms).toISOString());
  const toggle = (key: string, on: boolean) => setOff(new Set(on ? [...off()].filter((k) => k !== key) : [...off(), key]));
  const close = () => { props.onClose(); props.anchor.focus(); };
  const move = () => { const chosen = new Set(picked().map((i) => i.key)); close(); void moveAll(props.store, chosen, minutes()); };
  let list!: HTMLDivElement;

  const body = () => (
    <div class="move-later" ref={list}>
      <Segmented label="How much later" options={LENGTHS.map((m) => [String(m), fmtMinutes(m)] as const)} value={String(minutes())} onChange={(m) => setMinutes(Number(m))} />
      <ul>
        {/* By key, so a row and its focus stay while times change. */}
        <For each={keys()}>{(key) => (
          <Show when={items().find((i) => i.key === key)}>{(item) => {
            const moves = () => item().moves(minutes());
            const on = () => moves() && !off().has(key);
            return (
              <li><label data-stays={moves() ? undefined : ""}>
                <input type="checkbox" checked={on()} disabled={!moves()} onChange={(e) => toggle(key, e.currentTarget.checked)} />
                <span class="move-title">{item().title}</span>
                <span class="move-times">{clock(item().at)}<Show when={on()}><span aria-hidden="true"> → </span><span class="sr-only"> to </span><b>{clock(item().at + minutes() * 60_000)}</b></Show></span>
              </label></li>
            );
          }}</Show>
        )}</For>
      </ul>
    </div>
  );
  const button = () => <Button class="w-full" disabled={!picked().length} onClick={move}>Move{picked().length ? ` ${picked().length}` : ""}</Button>;
  const Phone = () => {
    onMount(() => list.querySelector<HTMLElement>("[aria-pressed=true]")?.focus());
    // The kit's sheet stays open beside the page. This one is for today, which
    // a press on the page can leave.
    const outside = (e: Event) => { if (!(e.target as Element).closest(".uc-sheet-panel")) props.onClose(); };
    document.addEventListener("pointerdown", outside, true);
    onCleanup(() => document.removeEventListener("pointerdown", outside, true));
    return <Sheet open onClose={close} title={TITLE} actions={button()}>{body()}</Sheet>;
  };
  return (
    <Show when={narrow()} fallback={
      <Popover open onOpenChange={(open) => { if (!open) props.onClose(); }} anchorRef={() => props.anchor} placement="bottom-end">
        <PopoverContent class="w-[340px] p-3.5" trapFocus aria-label={TITLE} onCloseAutoFocus={(e: Event) => { e.preventDefault(); props.anchor.focus(); }}>
          <h2 class="move-head">{TITLE}</h2>
          {body()}
          {button()}
        </PopoverContent>
      </Popover>
    }><Phone /></Show>
  );
}
