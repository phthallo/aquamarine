// Working now: the AI work in progress and the last runs that ended, in a
// widget and in a sheet listing all of it. Loaded when the widget first
// shows.
import { createEffect, createMemo, createSignal, onCleanup, Show, untrack } from "solid-js";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { BrowserTask } from "../types";
import { sitesDone } from "../browser_task";
import { fmtMinutes, fmtRelative, fmtTime, noteTitle } from "../format";
import { plainText } from "../markdown";
import { textScale } from "../text_size";
import { shownSummary } from "../ai_session";
import { changeText } from "../done_words";
import { asSentence, changes, NO_CHANGES, runResult, type RunResult } from "../run_result";
import { cardKey, cardSets, laterKey, openSet, setCardToShow, setTodayTab } from "../needs";
import { cardTitle } from "../needs_rows";
import { attempt } from "../notify";
import { isStopping, moreWorking, stopWork, retryWorking, watchWorking, working, writerName, type FinishedItem, type WorkItem } from "../working";
import { FinishedRow, WorkList, WorkRow } from "~/ui/work-row";
import { Sheet } from "~/ui/sheet";
import { Button } from "~/ui/button";
import { WidgetBody, WidgetEmpty, WidgetFailed, WidgetHeading } from "~/ui/widget";
import { useBox } from "~/ui/responsive";
import { OpenButton, type WidgetProps } from "./widgets";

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

// "2 changes" and "3 min", "needs you" and "1 min", or "next run 16:00".
function metaOf(store: Store, item: WorkItem, now: number) {
  const parts: string[] = [];
  if (item.kind === "waiting") {
    parts.push(`next run ${fmtTime(item.next_at, store.timeFormat, store.timezone)}`);
  } else {
    if (item.browser) parts.push(browserMeta(item.browser));
    if (item.step_count) parts.push(changes(item.step_count));
    const minutes = Math.max(0, Math.floor((now - Date.parse(item.at)) / 60_000));
    parts.push(minutes < 1 ? "just now" : fmtMinutes(minutes));
  }
  return parts;
}

// What follows a run's name: "run 2", where it runs, and who does it where
// the name doesn't say.
function factsOf(item: WorkItem, name: string) {
  const parts: string[] = [];
  if (item.kind === "session" && item.run_number) parts.push(`run ${item.run_number}`);
  const at = where(item);
  if (at) parts.push(at);
  if (item.writer.name && item.writer.name !== name) parts.push(item.writer.name);
  return parts;
}

// What a run is called, going or ended: what was asked of the AI, or the
// record a workflow or an agent works on, by its title where this device
// has it. The writer's name where the server holds no text.
function titleOf(store: Store, item: WorkItem | FinishedItem) {
  const t = item.writer.kind === "ai" ? null : item.target;
  const page = t && t.kind !== "task" ? store.pages.get(t.id) : undefined;
  const title = page?.title ? noteTitle(page) : t?.kind === "task" && store.tasks.get(t.id)?.title;
  return title || plainText(item.title) || writerName(item);
}

const openTask = (store: Store, nav: Nav, id: string, title: string) => void attempt(() => import("./browser_task").then((m) => { void m.showBrowserTask(store, nav, id, title); }));

function Row(props: { store: Store; nav: Nav; item: WorkItem; steps?: number | undefined }) {
  const store = useStore(props.store);
  const now = useNow();
  const item = () => props.item;
  const title = () => titleOf(store(), item());
  const open = () => {
    if (item().browser) return () => openTask(props.store, props.nav, item().id, title());
    const t = item().target;
    if (!t) return undefined;
    return () => (t.kind === "task" ? props.nav.task(t.id) : props.nav.page(t.id));
  };
  const steps = () => {
    const browser = item().browser;
    if (browser) return browserSteps(browser);
    const lines = item().steps.map(shownSummary);
    // Always a line for a live run, so its row keeps its height. The widget
    // shows the last change rather than "Working…".
    if (live() && (props.steps == null || item().step || !lines.length)) lines.push(`${item().step || "Working"}…`);
    return props.steps == null ? lines : lines.slice(-props.steps);
  };
  const live = () => {
    const browser = item().browser;
    return browser ? browser.state === "planning" || (browser.state === "running" && !browser.waiting.length) : item().kind !== "waiting";
  };
  return (
    <WorkRow
      writer={item().writer.kind}
      name={title()}
      facts={factsOf(item(), title())}
      meta={metaOf(store(), item(), now())}
      onOpen={open()}
      live={live()}
      steps={steps()}
      earlierSteps={item().browser || props.steps != null ? 0 : item().step_count - item().steps.length}
      from={item().handed_by && {
        name: item().handed_by!.name,
        onPlan: item().handed_by!.plan_id ? () => props.nav.page(item().handed_by!.plan_id!) : undefined,
      }}
      stopping={isStopping(item().id)}
      onStop={() => void attempt(() => stopWork(props.store, item()))}
    />
  );
}

function List(props: { store: Store; nav: Nav; items: WorkItem[]; steps?: number | undefined; after?: () => HTMLElement | null | undefined }) {
  return (
    <WorkList class="uc-work-list" items={props.items} after={() => props.after?.()}>
      {(item) => <Row store={props.store} nav={props.nav} item={item()} steps={props.steps} />}
    </WorkList>
  );
}

// The cards in Needs you that have its changes.
const setsOf = (store: Store, item: FinishedItem) =>
  item.waiting ? cardSets(store, (a) => (item.cards ? item.cards.includes(cardKey.changes([a]).slice("changes:".length)) : a.run_id === item.id)) : [];
const resultOf = (item: FinishedItem, inNeeds = false) => runResult({ saving: 0, undone: 0, dismissed: 0, ...item, inNeeds, failed: item.failed ?? 0 });

// The conversations that wait for an answer, which have not finished.
const waits = (items: FinishedItem[]) => items.filter((item) => item.asks);
// Those with something to review come first.
const over = (items: FinishedItem[]) => { const rest = items.filter((item) => !item.asks); return [...rest.filter((item) => item.proposed), ...rest.filter((item) => !item.proposed)]; };

// What came of a run that ended, with the change, its card in Needs you or the
// error for a second line. What else came of it follows an error and stands
// before a change.
function outcomeOf(store: Store, item: FinishedItem): { result: string; tone?: RunResult["tone"]; detail?: string | undefined; also?: string; more?: number } {
  const sets = setsOf(store, item);
  const { text, tone, also } = resultOf(item, sets.length > 0);
  const change = item.status !== "failed" && item.change;
  const line = change && sets[0] ? cardTitle(store, sets[0]) : change ? changeText(change, !item.proposed && !item.failed && !item.saving) : plainText(item.summary);
  const error = item.status === "failed" && line;
  return {
    // A run that left nothing says nothing.
    result: text === NO_CHANGES ? "" : text,
    ...(tone && { tone }),
    ...(error && also ? { detail: asSentence(error), also } : { detail: [also, line].filter(Boolean).join(". ") }),
    ...(change && { more: (sets.length || item.proposed || item.failed || item.made) - 1 })
  };
}

// The server counts a workflow's runs that left nothing in one row, those
// whose changes were all dismissed or undone in two more, and those that
// failed with one error in another. The latest run of such a row changes, so
// its id is the workflow, the result and the error, which keeps its focus.
// Any other row is a conversation or a session, whose latest run changes too.
function rowId(item: FinishedItem) {
  const left = item.asks || item.retrying || item.made || item.sent || item.proposed || item.failed || item.status === "stopped";
  return item.runs && item.workflow_id && !left ? `${item.workflow_id} ${resultOf(item).text} ${item.summary}` : item.group_id ?? item.id;
}

function FinishedList(props: { store: Store; nav: Nav; items: FinishedItem[]; onOpen?: () => void; after?: () => HTMLElement | null | undefined }) {
  const store = useStore(props.store);
  const now = useNow();
  const rows = () => props.items.map((run) => ({ id: rowId(run), group: run.group_id, run }));
  const toCard = (item: FinishedItem, other: () => void) => void openSet(props.store, () => setsOf(props.store, item), () => props.nav.go("today"), other);
  const open = (item: FinishedItem) => {
    props.onOpen?.();
    const run = item.status === "failed" ? `run=${item.id}` : "";
    const workflow = (at: string) => props.nav.go(`workflows?workflow=${item.workflow_id}${at && `&${at}`}`);
    if (item.workflow_id && !item.asks) return !run && setsOf(props.store, item).length ? toCard(item, () => workflow(`run=${item.id}`)) : workflow(run);
    const thread = props.store.ai.threads.find((t) => t.runs.some((r) => r.id === item.id));
    // An open conversation has the buttons of what waits in it.
    if (thread && props.nav.aiReply?.(thread.id)) return;
    if (item.asks) {
      setCardToShow(laterKey.question(item.id));
      setTodayTab("needs");
      return props.nav.open("today");
    }
    const past = () => {
      if (thread && props.nav.aiThread) props.nav.aiThread(thread.id);
      else props.nav.go(`settings/history?run=${item.id}`);
    };
    if (item.waiting) return toCard(item, past);
    if (item.status !== "failed" || thread) return past();
    // Only the run says whether it was a task in the member's browser.
    const { generation } = props.store;
    void props.store.api.aiRunStatus(item.id).then((run) => !!run.browser, () => false).then((browser) => {
      if (props.store.stale(generation)) return;
      if (browser) openTask(props.store, props.nav, item.id, titleOf(props.store, item));
      else past();
    });
  };
  return (
    <WorkList class="uc-work-ended-list" items={rows()} after={() => props.after?.()}>
      {(row) => {
        const item = () => row().run;
        // Several runs share no record. A workflow's quiet row keeps its
        // name when a second run joins it.
        const shared = () => (item().runs ?? 1) > 1 || (item().workflow_id && resultOf(item()).tone === "quiet");
        const title = () => (shared() ? plainText(item().title) : titleOf(store(), item()));
        const by = () => item().writer.name;
        return (
          <FinishedRow
            writer={item().writer.kind}
            name={title()}
            runs={item().runs}
            facts={by() && by() !== title() ? [by()!] : []}
            when={(now(), fmtRelative(item().at))}
            {...outcomeOf(store(), item())}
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
      <List store={props.store} nav={props.nav} items={all().items} />
      <Show when={all().next}>
        <Button variant="ghost" size="sm" disabled={loading()} onClick={() => void more()}>Show more</Button>
      </Show>
      <FinishedList store={props.store} nav={props.nav} items={waits(all().finished)} onOpen={props.onClose} />
      <Show when={over(all().finished).length}>
        <section>
          <WidgetHeading>Recently finished</WidgetHeading>
          <FinishedList store={props.store} nav={props.nav} items={over(all().finished)} onOpen={props.onClose} />
        </section>
      </Show>
    </Sheet>
  );
}

// The padding of .widget-body and the gap of .working-widget.
const PAD = 16;
const GAP = 8;
// A tile this tall keeps room for a finished row under the running ones.
const TALL = 280;
// A running row before one is measured.
const ROW = 70;

// The work in progress, as many rows as fit the tile, then the last runs
// that ended in the room left.
export function WorkingWidget(props: WidgetProps) {
  const store = useStore(props.store);
  onCleanup(watchWorking(props.store));
  const [root, setRoot] = createSignal<HTMLDivElement>();
  const box = useBox(root);
  const [running, setRunning] = createSignal<HTMLDivElement>();
  const used = useBox(running);
  const all = createMemo(() => { const now = (store(), working(props.store)); return { ...now, finished: over(now.finished), asks: waits(now.finished) }; });
  const [open, setOpen] = createSignal(false);
  // The tallest row drawn since the list or the width last changed. It only
  // grows until then, so a tall row that is dropped for its height stays out.
  const [row, setRow] = createSignal(0);
  createEffect<string>((before) => {
    const list = `${box().width} ${all().items.map((i) => i.id).join()}`;
    used();
    const drawn = [...(running()?.querySelectorAll<HTMLElement>(".uc-work") ?? [])].map((r) => r.offsetHeight);
    setRow((last) => Math.max(list === before ? last : 0, ...drawn));
    return list;
  }, "");
  // A height that follows the text size reads "calc(30px * 1.3)".
  const px = (name: string) => {
    const [, scaled, value] = /^\s*(calc\()?([\d.]+)/.exec(getComputedStyle(root()!).getPropertyValue(name)) ?? [];
    return (Number(value) || 0) * (scaled ? textScale() : 1);
  };
  // The heading line and "+N more" are each as tall as a small button.
  const line = () => px("--btn-h-sm");
  // In a small tile a long title makes a finished row taller, which is known
  // once it was drawn at this width.
  const [drawn, setDrawn] = createSignal({ width: 0, rows: new Map<string, number>() }, { equals: false });
  createEffect(() => {
    const { width } = box(), items = [...asks(), ...ended()], now = untrack(drawn);
    const rows = now.width === width ? now.rows : new Map<string, number>();
    const found = [...(root()?.querySelectorAll<HTMLElement>(".uc-work-ended") ?? [])];
    let changed = now.width !== width;
    if (found.length === items.length) for (const [i, item] of items.entries()) {
      const height = found[i]!.offsetHeight;
      if (rows.get(rowId(item)) === height) continue;
      rows.set(rowId(item), height);
      changed = true;
    }
    if (changed) setDrawn({ width, rows });
  });
  const endedRow = (item: FinishedItem) => Math.max(drawn().rows.get(rowId(item)) ?? 0, px(outcomeOf(store(), item).detail ? "--uc-ended-two" : "--uc-ended-one"));
  // At least one, under the running rows, and no more than leave room for one.
  const asks = () => {
    const { items, asks } = all();
    if (!box().height) return asks.slice(0, 3);
    let room = box().height - PAD - (items.length ? (row() || ROW * textScale()) + GAP : 0);
    const cut = asks.findIndex((item) => (room -= endedRow(item)) < 0);
    return cut < 0 ? asks : asks.slice(0, Math.max(1, cut));
  };
  const hidden = () => all().count - shown().length + all().asks.length - asks().length;
  const shown = () => {
    const { count, items, finished } = all();
    if (!box().height) return items.slice(0, 2);
    const rows = (room: number) => Math.max(1, Math.floor((room + GAP) / ((row() || ROW * textScale()) + GAP)));
    const waiting = asks().reduce((sum, item) => sum + endedRow(item), 0);
    const room = box().height - PAD - (waiting && waiting + GAP) - (finished.length && box().height >= TALL ? GAP + line() + endedRow(finished[0]!) : 0);
    const fit = rows(room);
    return items.slice(0, count > fit ? rows(room - GAP - line()) : fit);
  };
  // The room under the running rows, none until they are measured. useBox rounds down, so the
  // running rows can be up to 1px taller.
  const left = () => {
    if (!all().items.length && !all().asks.length) return box().height - PAD;
    return used().height ? box().height - PAD - (used().height + 1) - GAP : 0;
  };
  const ended = createMemo<FinishedItem[]>((before) => {
    const { finished } = all();
    const items = [...all().items, ...all().asks];
    if (!box().height) return finished.slice(0, 3);
    // The first running row is not measured yet: as many rows as before, so
    // the focused one stays.
    if (items.length && !used().height) return finished.slice(0, before.length);
    let room = left() - line();
    const over = finished.findIndex((item) => (room -= endedRow(item)) < 0);
    return over < 0 ? finished : finished.slice(0, Math.max(items.length ? 0 : 1, over));
  }, []);
  return (
    <WidgetBody class="working-widget" ref={setRoot}>
      <OpenButton head={props.head} label="Open Today" onOpen={() => props.nav.open("today")} />
      <div class="working-widget-running" ref={setRunning} hidden={!all().items.length && !all().asks.length}>
        <List store={props.store} nav={props.nav} items={shown()} steps={1} after={() => root()?.querySelector<HTMLElement>(".uc-work-ended-list > li") ?? root()} />
        <FinishedList store={props.store} nav={props.nav} items={asks()} after={() => root()?.querySelector<HTMLElement>(".uc-work, .uc-work-ended-list > li") ?? root()} />
        <Show when={hidden()}>
          <Button variant="ghost" size="sm" class="working-now-more" onClick={() => setOpen(true)}>+{hidden()} more</Button>
        </Show>
      </div>
      {/* Where no row fits, the heading line alone still leads to them. Hidden
          rather than removed, so that the list can hand its focus on. */}
      <Show when={all().finished.length}>
        <section hidden={!ended().length && left() < line()}>
          <div class="working-ended-head">
            <WidgetHeading>Recently finished</WidgetHeading>
            <Show when={all().finished.length > ended().length}>
              <Button variant="ghost" size="sm" onClick={() => setOpen(true)}>Show all</Button>
            </Show>
          </div>
          <FinishedList store={props.store} nav={props.nav} items={ended()} after={() => root()?.querySelector<HTMLElement>(".uc-work") ?? root()} />
        </section>
      </Show>
      <Show when={!all().items.length && !all().asks.length && !all().finished.length && all().status !== "waiting"}>
        <Show when={all().status === "failed"} fallback={<WidgetEmpty text="Nothing running" />}><WidgetFailed text="Working now didn't load" retry={retryWorking} /></Show>
      </Show>
      <AllSheet store={props.store} nav={props.nav} open={open()} onClose={() => setOpen(false)} />
    </WidgetBody>
  );
}
