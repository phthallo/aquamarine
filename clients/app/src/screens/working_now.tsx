// Working now: the AI work in progress, as rows on Today above the
// timeline, in a widget and in a sheet listing all of it. Loaded when
// Today or the widget first shows.
import { createSignal, For, onCleanup, Show } from "solid-js";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import { fmtMinutes, fmtTime } from "../format";
import { attempt } from "../notify";
import { isStopping, moreWorking, stopWork, watchWorking, working, writerName, type WorkItem } from "../working";
import { WorkRow } from "~/ui/work-row";
import { Sheet } from "~/ui/sheet";
import { Button } from "~/ui/button";
import { WidgetBody, WidgetEmpty } from "~/ui/widget";
import { rowsThatFit, TILE_WIDTHS, useBox } from "~/ui/responsive";
import { OpenButton, type WidgetProps } from "./widgets";

// Rows Today shows before "+N running" (plan U, Volume).
const TODAY_ROWS = 3;
// Step lines a row on Today lists; the full list shows more.
const TODAY_STEPS = 3;

// The writer hues of section U, as activity.ts gives them: AI and agents
// violet, workflows teal.
const writerHue = (kind: WorkItem["writer"]["kind"]) => (kind === "workflow" ? "var(--hue-teal)" : "var(--hue-violet)");

// Where a run goes on, when not on the server.
function where(item: WorkItem) {
  const on = item.ran_on;
  if (on?.kind !== "device") return "";
  return on.platform === "runner" ? `on ${on.device_name || "a runner"}` : `on ${on.device_name || "a device"}`;
}

// "2 changes · 3 min", "run 2 · 1 min", "next run 16:00", with where it runs.
function metaOf(store: Store, item: WorkItem, now: number) {
  const parts: string[] = [];
  if (item.kind === "waiting") {
    parts.push(`next run ${fmtTime(item.next_at, store.timeFormat, store.timezone)}`);
  } else {
    if (item.kind === "session" && item.run_number) parts.push(`run ${item.run_number}`);
    if (item.step_count) parts.push(`${item.step_count} change${item.step_count === 1 ? "" : "s"}`);
    const minutes = Math.max(0, Math.floor((now - Date.parse(item.at)) / 60_000));
    parts.push(minutes < 1 ? "just now" : fmtMinutes(minutes));
  }
  const at = where(item);
  if (at) parts.push(at);
  return parts.join(" · ");
}

// The record the work is on, by its title where this device has it.
function targetTitle(store: Store, item: WorkItem) {
  const t = item.target;
  if (!t) return null;
  return t.kind === "task" ? store.tasks.get(t.id)?.title ?? null : store.pages.get(t.id)?.title ?? null;
}

function Row(props: { store: Store; nav: Nav; item: WorkItem; compact: boolean; steps?: number | undefined }) {
  const store = useStore(props.store);
  const now = useNow();
  const item = () => props.item;
  // An assistant run is named by what was asked; a workflow by the record it is on.
  const title = () => (store(), item().writer.kind === "ai" ? item().title : targetTitle(props.store, item()) ?? item().title);
  const writer = () => (item().writer.kind === "ai" ? writerName(item()) : item().writer.name ?? item().title);
  const open = () => {
    const t = item().target;
    if (!t) return undefined;
    return () => (t.kind === "task" ? props.nav.task(t.id) : props.nav.page(t.id));
  };
  const steps = () => (props.steps == null ? item().steps : item().steps.slice(-props.steps));
  return (
    <WorkRow
      hue={writerHue(item().writer.kind)}
      writer={writer()}
      title={title() === writer() ? "" : title()}
      meta={metaOf(store(), item(), now())}
      onOpen={open()}
      live={item().kind !== "waiting"}
      steps={steps()}
      earlierSteps={item().step_count - steps().length}
      compact={props.compact}
      from={item().handed_by && {
        name: item().handed_by!.name,
        onPlan: item().handed_by!.plan_id ? () => props.nav.page(item().handed_by!.plan_id!) : undefined,
      }}
      stopping={isStopping(item().id)}
      onStop={() => void attempt(() => stopWork(props.store, item()))}
    />
  );
}

function List(props: { store: Store; nav: Nav; items: WorkItem[]; compact: boolean; steps?: number | undefined }) {
  return (
    <ul class="uc-work-list">
      <For each={props.items}>{(item) => <Row store={props.store} nav={props.nav} item={item} compact={props.compact} steps={props.steps} />}</For>
    </ul>
  );
}

// Every piece of work in progress, paged, in a sheet.
function AllSheet(props: { store: Store; nav: Nav; open: boolean; onClose: () => void }) {
  const store = useStore(props.store);
  const all = () => (store(), working(props.store));
  const [loading, setLoading] = createSignal(false);
  const more = async () => {
    setLoading(true);
    try { await attempt(() => moreWorking(props.store)); } finally { setLoading(false); }
  };
  return (
    <Sheet open={props.open} onClose={props.onClose} title="Working now" class="working-sheet">
      <List store={props.store} nav={props.nav} items={all().items} compact={false} />
      <Show when={all().next}>
        <Button variant="ghost" size="sm" disabled={loading()} onClick={() => void more()}>Show more</Button>
      </Show>
    </Sheet>
  );
}

// Above Today's timeline: nothing while nothing runs.
export function WorkingNow(props: { store: Store; nav: Nav }) {
  const store = useStore(props.store);
  onCleanup(watchWorking(props.store));
  const all = () => (store(), working(props.store));
  const [open, setOpen] = createSignal(false);
  const [root, setRoot] = createSignal<HTMLElement>();
  const box = useBox(root);
  // As narrow as a compact tile: a phone, or Today in a narrow pane.
  const compact = () => box().width > 0 && box().width < TILE_WIDTHS.compact;
  const extra = () => all().count - Math.min(all().items.length, TODAY_ROWS);
  return (
    <Show when={all().items.length}>
      <section class="working-now" aria-labelledby="working-now-head" ref={setRoot}>
        <h2 id="working-now-head" class="working-now-head">Working now</h2>
        <div aria-live="polite">
          <List store={props.store} nav={props.nav} items={all().items.slice(0, TODAY_ROWS)} compact={compact()} steps={TODAY_STEPS} />
        </div>
        <Show when={extra() > 0}>
          <Button variant="ghost" size="sm" class="working-now-more" onClick={() => setOpen(true)}>+{extra()} running</Button>
        </Show>
        <AllSheet store={props.store} nav={props.nav} open={open()} onClose={() => setOpen(false)} />
      </section>
    </Show>
  );
}

const ROW = 64;
const PAD = 16;

// The work in progress, as many rows as fit the tile, compact below a medium tile.
export function WorkingWidget(props: WidgetProps) {
  const store = useStore(props.store);
  onCleanup(watchWorking(props.store));
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const all = () => (store(), working(props.store));
  const [open, setOpen] = createSignal(false);
  const fit = () => rowsThatFit(box().height - PAD, ROW, 2);
  const shown = () => all().items.slice(0, Math.max(1, fit() - (all().count > fit() ? 1 : 0)));
  return (
    <WidgetBody class="working-widget" ref={setRoot}>
      <OpenButton head={props.head} label="Open Today" onOpen={() => props.nav.open("today")} />
      <Show when={all().items.length} fallback={<WidgetEmpty text="Nothing running" />}>
        <List store={props.store} nav={props.nav} items={shown()} compact={props.size() !== "full"} steps={1} />
        <Show when={all().count > shown().length}>
          <Button variant="ghost" size="sm" class="working-now-more" onClick={() => setOpen(true)}>+{all().count - shown().length} running</Button>
        </Show>
        <AllSheet store={props.store} nav={props.nav} open={open()} onClose={() => setOpen(false)} />
      </Show>
    </WidgetBody>
  );
}
