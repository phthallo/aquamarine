// Working now: the AI work in progress, as rows on Today above the
// timeline, in a widget, which also lists the last runs that ended, and in
// a sheet listing all of it. Loaded when Today or the widget first shows.
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { BrowserTask } from "../types";
import { sitesDone } from "../browser_task";
import { fmtMinutes, fmtRelative, fmtTime } from "../format";
import { plainText } from "../markdown";
import { setTodayTab } from "../needs";
import { attempt } from "../notify";
import { isStopping, moreWorking, stopWork, watchingWorking, watchWorking, working, writerName, type FinishedItem, type WorkItem } from "../working";
import { FinishedRow, WorkList, WorkRow } from "~/ui/work-row";
import { Sheet } from "~/ui/sheet";
import { Button } from "~/ui/button";
import { WidgetBody, WidgetEmpty, WidgetHeading } from "~/ui/widget";
import { TILE_WIDTHS, useBox } from "~/ui/responsive";
import { OpenButton, type WidgetProps } from "./widgets";

// Rows Today shows before "+N more" (plan U, Volume).
const TODAY_ROWS = 3;
// Step lines a row on Today lists; the full list shows more.
const TODAY_STEPS = 3;

const writerHue = (kind: WorkItem["writer"]["kind"]) => (kind === "workflow" ? "var(--mark-workflow)" : "var(--mark-agent)");

const changes = (n: number) => `${n} change${n === 1 ? "" : "s"}`;

// Where a run goes on, when not on the server.
function where(item: WorkItem) {
  const on = item.ran_on;
  if (on?.kind !== "device") return "";
  return on.platform === "runner" ? `on ${on.device_name || "a runner"}` : `on ${on.device_name || "a device"}`;
}

// A browser task's place: "2 of 4 sites", or what holds it up.
function browserMeta(task: BrowserTask) {
  if (task.state === "planning") return "finding sites";
  if (task.state === "ready") return "ready to open";
  if (task.state === "paused") return "paused";
  return task.waiting.length ? "needs you" : sitesDone(task);
}

// What a browser task does now, with the site it is on.
const browserSteps = (task: BrowserTask) =>
  task.sites.filter((s) => s.step && (s.state === "now" || s.state === "waiting")).map((s) => `${s.site}: ${s.step}`);

// "2 changes" and "3 min", "run 2" and "1 min", or "next run 16:00", with
// where it runs.
function metaOf(store: Store, item: WorkItem, now: number) {
  const parts: string[] = [];
  if (item.kind === "waiting") {
    parts.push(`next run ${fmtTime(item.next_at, store.timeFormat, store.timezone)}`);
  } else {
    if (item.browser) parts.push(browserMeta(item.browser));
    if (item.kind === "session" && item.run_number) parts.push(`run ${item.run_number}`);
    if (item.step_count) parts.push(changes(item.step_count));
    const minutes = Math.max(0, Math.floor((now - Date.parse(item.at)) / 60_000));
    parts.push(minutes < 1 ? "just now" : fmtMinutes(minutes));
  }
  const at = where(item);
  if (at) parts.push(at);
  return parts;
}

// What a run is called, going or ended: what was asked of the AI, or the
// record a workflow or an agent works on, by its title where this device
// has it. The writer's name where the server holds no text.
function titleOf(store: Store, item: WorkItem | FinishedItem) {
  const t = item.writer.kind === "ai" ? null : item.target;
  const record = t && (t.kind === "task" ? store.tasks.get(t.id) : store.pages.get(t.id));
  return record?.title || plainText(item.title) || writerName(item);
}

function Row(props: { store: Store; nav: Nav; item: WorkItem; compact: boolean; steps?: number | undefined }) {
  const store = useStore(props.store);
  const now = useNow();
  const item = () => props.item;
  const title = () => titleOf(store(), item());
  const writer = () => (item().writer.kind === "ai" ? writerName(item()) : item().writer.name ?? item().title);
  const open = () => {
    if (item().browser) return () => void attempt(() => import("./browser_task").then((m) => { void m.showBrowserTask(props.store, props.nav, item().id, title()); }));
    const t = item().target;
    if (!t) return undefined;
    return () => (t.kind === "task" ? props.nav.task(t.id) : props.nav.page(t.id));
  };
  const steps = () => {
    const browser = item().browser;
    if (browser) return browserSteps(browser);
    return props.steps == null ? item().steps : item().steps.slice(-props.steps);
  };
  const live = () => {
    const browser = item().browser;
    return browser ? browser.state === "planning" || (browser.state === "running" && !browser.waiting.length) : item().kind !== "waiting";
  };
  return (
    <WorkRow
      hue={writerHue(item().writer.kind)}
      writer={writer()}
      title={title() === writer() ? "" : title()}
      meta={metaOf(store(), item(), now())}
      onOpen={open()}
      live={live()}
      steps={steps()}
      earlierSteps={item().browser ? 0 : item().step_count - steps().length}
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

function List(props: { store: Store; nav: Nav; items: WorkItem[]; compact: boolean; steps?: number | undefined; after?: () => HTMLElement | null | undefined }) {
  return (
    <WorkList class="uc-work-list" items={props.items} after={() => props.after?.()}>
      {(item) => <Row store={props.store} nav={props.nav} item={item()} compact={props.compact} steps={props.steps} />}
    </WorkList>
  );
}

// What came of a run that ended, the first of these that applies.
function outcomeOf(item: FinishedItem): { outcome: string; tone?: "review" | "failed" } {
  const summary = plainText(item.summary);
  const review = item.waiting ? `${changes(item.waiting)} to review` : "";
  if (item.status === "failed") return { outcome: review ? `Failed, ${review}` : summary ? `Failed: ${summary}` : "Failed", tone: "failed" };
  if (review) return { outcome: review, tone: "review" };
  if (item.status === "stopped") return { outcome: "Stopped" };
  return { outcome: summary || (item.made ? `${changes(item.made)} made` : "Done") };
}

function FinishedList(props: { store: Store; nav: Nav; items: FinishedItem[] }) {
  const store = useStore(props.store);
  const now = useNow();
  const open = (item: FinishedItem) => {
    if (item.workflow_id) return props.nav.go(`workflows?workflow=${item.workflow_id}`);
    if (item.waiting) {
      setTodayTab("needs");
      return props.nav.open("today");
    }
    const thread = props.store.ai.threads.find((t) => t.runs.some((r) => r.id === item.id));
    if (thread && props.nav.aiThread) props.nav.aiThread(thread.id);
    else props.nav.go("settings/history");
  };
  return (
    <WorkList class="uc-work-ended-list" items={props.items}>
      {(item) => {
        const title = () => titleOf(store(), item());
        const writer = () => item().writer.name ?? undefined;
        const result = () => outcomeOf(item());
        return (
          <FinishedRow
            title={title()}
            when={(now(), fmtRelative(item().at))}
            writer={writer() === title() ? undefined : writer()}
            outcome={result().outcome}
            tone={result().tone}
            onOpen={() => open(item())}
          />
        );
      }}
    </WorkList>
  );
}

// Every piece of work in progress, paged, and the last runs that ended.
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
      <Show when={all().finished.length}>
        <section>
          <WidgetHeading>Recently finished</WidgetHeading>
          <FinishedList store={props.store} nav={props.nav} items={all().finished} />
        </section>
      </Show>
    </Sheet>
  );
}

// Above Today's timeline: nothing while nothing runs. With `onLate`, what the
// first answer adds after the timeline is drawn stays out until `opened`, so
// the timeline doesn't move, and `onLate` is told how many rows that is.
export function WorkingNow(props: { store: Store; nav: Nav; drawn?: boolean; opened?: boolean; onLate?: ((count: number) => void) | undefined }) {
  const store = useStore(props.store);
  const all = () => (store(), working(props.store));
  const before = untrack(all);
  const drawn = untrack(() => !!props.drawn);
  // A widget showing the rows already has the first answer.
  const answered = watchingWorking(props.store);
  const late = createMemo<ReadonlySet<string> | null>((ids) => {
    if (ids || !props.onLate) return ids;
    const now = all();
    if (now.status !== "loaded" || (now === before && !drawn && !answered)) return null;
    const shown = new Set(drawn ? [] : before.items.map((i) => i.id));
    return new Set(now.items.map((i) => i.id).filter((id) => !shown.has(id)));
  }, null);
  const rows = createMemo(() => (props.opened ? all().items : all().items.filter((i) => !late()?.has(i.id))));
  createEffect(() => props.onLate?.(all().items.length - rows().length));
  onCleanup(() => props.onLate?.(0));
  onCleanup(watchWorking(props.store));
  const [open, setOpen] = createSignal(false);
  const [root, setRoot] = createSignal<HTMLElement>();
  const box = useBox(root);
  // As narrow as a compact tile: a phone, or Today in a narrow pane.
  const compact = () => box().width > 0 && box().width < TILE_WIDTHS.compact;
  const extra = () => all().count - Math.min(rows().length, TODAY_ROWS);
  return (
    <>
      <Show when={rows().length}>
        <section class="working-now" aria-labelledby="working-now-head" ref={setRoot}>
          <h2 id="working-now-head" class="working-now-head">Working now</h2>
          <div aria-live="polite">
            <List store={props.store} nav={props.nav} items={rows().slice(0, TODAY_ROWS)} compact={compact()} steps={TODAY_STEPS} />
          </div>
          <Show when={extra() > 0}>
            <Button variant="ghost" size="sm" class="working-now-more" onClick={() => setOpen(true)}>+{extra()} more</Button>
          </Show>
        </section>
      </Show>
      <AllSheet store={props.store} nav={props.nav} open={open()} onClose={() => setOpen(false)} />
    </>
  );
}

// The padding of .widget-body and the gap of .working-widget.
const PAD = 16;
const GAP = 8;
// A tile this tall keeps room for a finished row under the running ones.
const TALL = 280;
// A running row before one is measured.
const ROW = 100;

// The work in progress, as many rows as fit the tile, compact below a full
// tile, then the last runs that ended in the room left.
export function WorkingWidget(props: WidgetProps) {
  const store = useStore(props.store);
  onCleanup(watchWorking(props.store));
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const [running, setRunning] = createSignal<HTMLDivElement>();
  const used = useBox(running);
  const all = () => (store(), working(props.store));
  const [open, setOpen] = createSignal(false);
  const compact = () => props.size() !== "full";
  // The tallest row drawn since the list or the layout last changed. It only
  // grows until then, so a tall row that is dropped for its height stays out.
  const [row, setRow] = createSignal(0);
  createEffect<string>((before) => {
    const list = `${compact()} ${all().items.map((i) => i.id).join()}`;
    used();
    const drawn = [...(running()?.querySelectorAll<HTMLElement>(".uc-work") ?? [])].map((r) => r.offsetHeight);
    setRow((last) => Math.max(list === before ? last : 0, ...drawn));
    return list;
  }, "");
  const px = (name: string) => parseFloat(getComputedStyle(root()!).getPropertyValue(name)) || 0;
  // The heading line and "+N more" are each as tall as a small button.
  const line = () => px("--btn-h-sm");
  const shown = () => {
    const { count, items, finished } = all();
    if (!box().height) return items.slice(0, 2);
    const rows = (room: number) => Math.max(1, Math.floor((room + GAP) / ((row() || ROW) + GAP)));
    const room = box().height - PAD - (finished.length && box().height >= TALL ? GAP + line() + px("--uc-ended-row") : 0);
    const fit = rows(room);
    return items.slice(0, count > fit ? rows(room - GAP - line()) : fit);
  };
  // The room under the running rows. None until they are measured, so the
  // runs that ended never push past the tile.
  const left = () => {
    if (!all().items.length) return box().height - PAD;
    return used().height ? box().height - PAD - used().height - GAP : 0;
  };
  const ended = () => {
    const { items, finished } = all();
    if (!box().height) return finished.slice(0, 3);
    return finished.slice(0, Math.max(items.length ? 0 : 1, Math.floor((left() - line()) / px("--uc-ended-row"))));
  };
  return (
    <WidgetBody class="working-widget" ref={setRoot}>
      <OpenButton head={props.head} label="Open Today" onOpen={() => props.nav.open("today")} />
      <div class="working-widget-running" ref={setRunning} hidden={!all().items.length}>
        <List store={props.store} nav={props.nav} items={shown()} compact={compact()} steps={1} after={() => root()?.querySelector<HTMLElement>(".uc-work-ended-list > li") ?? root()} />
        <Show when={all().count > shown().length}>
          <Button variant="ghost" size="sm" class="working-now-more" onClick={() => setOpen(true)}>+{all().count - shown().length} more</Button>
        </Show>
      </div>
      {/* Where no row fits, the heading line alone still leads to them. */}
      <Show when={ended().length || (all().finished.length && left() >= line())}>
        <section>
          <div class="working-ended-head">
            <WidgetHeading>Recently finished</WidgetHeading>
            <Show when={all().finished.length > ended().length}>
              <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Show all</Button>
            </Show>
          </div>
          <FinishedList store={props.store} nav={props.nav} items={ended()} />
        </section>
      </Show>
      <Show when={!all().items.length && !all().finished.length && all().status !== "waiting"}>
        <WidgetEmpty text={all().status === "failed" ? "Working now didn't load" : "Nothing running"} />
      </Show>
      <AllSheet store={props.store} nav={props.nav} open={open()} onClose={() => setOpen(false)} />
    </WidgetBody>
  );
}
