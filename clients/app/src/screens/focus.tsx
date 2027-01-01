import { createSignal, createMemo, createEffect, on, onCleanup, onMount, For, Show, Suspense } from "solid-js";
import { lazy } from "../lazy";
import { mountScreen, useStore } from "../solid";
import { taskBlock, type Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { FocusSession, FocusThen, Task } from "../types";
import { Button, buttonVariants } from "~/ui/button";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import { CheckButton } from "~/ui/check-button";
import { Progress } from "~/ui/progress";
import { Segmented } from "~/ui/segmented";
import { desktopKeys } from "../platform";
import { RecordRow } from "~/ui/record-row";
import { Check, FileText, Minus } from "lucide-solid";
import { ownMenu } from "../menu_target";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger
} from "~/ui/dropdown-menu";
import { pickFirst } from "~/ui/menu-styles";
import { attempt } from "../notify";
import { isClosed, isWontDo } from "../task_status";
import { doneLabel, laterTime, timesOf } from "../task_times";
import { finishTime } from "../task_time_edits";
import { fmtClock, fmtMinutes, fmtRelative, fmtTime, fmtTimeSpan } from "../format";
import { screenKey } from "../keys";
import { Section } from "./today";
import { ProjectName } from "../views/task_meta_line";
import { pickRecord } from "./widgets";
import { taskEditor, withCompletion } from "./task_editor";
import { Facts } from "~/ui/facts";
import { dayOf } from "../zone";
import "../styles/later/focus_screen.css";

const EXTEND_STEPS = [5, 10, 15, 30, 60, 120];
// What + and - on the keyboard add or take away.
const STEP = 15;
const MAX_MINUTES = 240;
const keyOwners: object[] = [];

// The lengths offered beside the default one, and "Auto-extend", which starts
// at "Focus length" with auto-extend on.
const PRESETS = [15, 25, 50, 90];
const AUTO_EXTEND = "auto";
// Desktop app only; shows nothing while the activity log is off.
const SessionActivity = lazy(() => import("../activity_log_view").then((m) => ({ default: m.SessionActivity })));

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

// A focus session: a card with the task, its block's time range, the time
// left and its subtasks. Without an id the screen shows the running
// session, or offers the task scheduled now; with an id, that session.
export function Focus(props: { store: Store; nav: Pick<Nav, "go">; id?: string | undefined }) {
  const store = useStore(props.store);
  const tz = () => store().pref("timezone") || undefined;
  const [now, setNow] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  const [actionsOpen, setActionsOpen] = createSignal(false);
  // Opened with "/", the menu starts on its first item.
  let actionsByKey = false;
  const [extendOpen, setExtendOpen] = createSignal(false);
  const tick = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(tick));
  let root!: HTMLDivElement;
  let subtaskInput: HTMLInputElement | undefined;

  const session = (): FocusSession | null => (props.id ? store().focusSessions.get(props.id) : store().runningFocus) || null;
  const task = (): Task | null => {
    const id = session()?.task_id;
    return (id && store().tasks.get(id)) || null;
  };
  // The task with the time that is worked on: the last that has started, also
  // once a later one is the next.
  const worked = () => {
    const t = task();
    return t && (timesOf(t, tz()).filter((x) => t.other_times?.length && !isClosed(x) && x.scheduled_at && Date.parse(x.scheduled_at) <= now()).at(-1) ?? t);
  };
  onMount(() => {
    if (props.id && !props.store.focusSessions.has(props.id)) attempt(() => props.store.loadFocusSession(props.id!));
  });

  async function act(call: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    await attempt(call);
    setBusy(false);
  }

  const timing = createMemo(() => {
    const s = session();
    if (!s) return null;
    const started = Date.parse(s.started_at);
    const end = started + s.planned_minutes * 60000;
    // The range starts at the block's start when the session began during it.
    const t = task();
    const block = t ? taskBlock(t) : s.task_scheduled_at ? { start: Date.parse(s.task_scheduled_at), end: end } : null;
    const from = block && block.start <= started && block.end > started ? block.start : started;
    // `now` ticks once a second, so it can be older than a session that just started.
    const at = s.ended_at ? Date.parse(s.ended_at) : Math.max(now(), started);
    const left = Math.round((end - at) / 1000);
    return {
      from, end, left, over: left < 0,
      elapsed: Math.max(0, Math.floor((at - started) / 1000)),
      total: Math.round((end - from) / 60000),
      fill: Math.min(1, Math.max(0, (at - from) / (end - from)))
    };
  });

  // Subtasks are not in the store's map; they load with the task.
  const [subtasks, setSubtasks] = createSignal<Task[]>([]);
  const [isSubtask, setIsSubtask] = createSignal(false);
  const [adding, setAdding] = createSignal(false);
  const [subtaskText, setSubtaskText] = createSignal("");
  createEffect(on(() => session()?.task_id, (id) => {
    setSubtasks([]);
    setIsSubtask(!!id && !!props.store.knownTask(id)?.parent_id);
    if (id) props.store.api.task(id).then((full) => {
      if (session()?.task_id !== id) return;
      setSubtasks(full.subtasks || []);
      setIsSubtask(!!full.parent_id);
    }).catch(() => {});
  }));

  function toggleSubtask(sub: Task) {
    act(async () => {
      const next = isClosed(sub) ? await props.store.reopenTask(sub.id) : await props.store.completeTask(sub.id);
      const list = subtasks().map((x) => (x.id === sub.id ? withCompletion(x, next) : x));
      setSubtasks(list);
      // Checking off the last subtask completes the task, unless it is planned again later.
      const s = session(), t = worked();
      if (s && !s.ended_at && !(t && laterTime(t)) && next.status === "done" && list.every(isClosed)) await props.store.finishFocus(s.id, "finished", "done");
    });
  }

  async function addSubtask() {
    const line = subtaskText().trim();
    const id = session()?.task_id;
    if (!line || !id) return;
    setSubtaskText("");
    await act(async () => {
      const made = await props.store.createTask({ title: line, parent_id: id });
      setSubtasks((list) => [...list, made]);
    });
  }

  function openSubtaskInput() {
    if (isSubtask()) return;
    setAdding(true);
    queueMicrotask(() => subtaskInput?.focus());
  }

  const running = () => {
    const s = session();
    return s && !s.ended_at ? s : null;
  };
  const finish = (then?: FocusThen) => {
    const s = running();
    const t = then && then !== "pause" ? worked() : null;
    // Only the time it was planned for is done while a later one remains.
    if (s && t && laterTime(t)) {
      act(async () => {
        const from = Date.parse(t.scheduled_at || "");
        // As the server does for one time: a block that was over stays as it is.
        const minutes = taskBlock(t) && taskBlock(t)!.end < Date.parse(s.started_at) ? 0 : Math.ceil((Date.now() - from) / 60000);
        await props.store.finishFocus(s.id, "finished");
        await finishTime(props.store, t, then === "done_now" && minutes > 0 && minutes <= 1440 ? minutes : undefined);
      });
    } else if (s) act(() => props.store.finishFocus(s.id, then === "pause" || !then ? "stopped" : "finished", then));
  };
  const stretch = (minutes: number) => {
    const s = running();
    if (s) act(() => props.store.stretchFocus(s.id, minutes));
  };
  const toggleAuto = () => {
    const s = running();
    if (s) act(() => props.store.autoExtendFocus(s.id, !s.auto_extend));
  };
  const moveToInbox = () => {
    const s = running();
    if (!s) return;
    act(async () => {
      await props.store.finishFocus(s.id, "stopped");
      if (s.task_id) await props.store.unscheduleTask(s.task_id);
    });
  };
  const editTask = () => {
    const id = session()?.task_id;
    if (id) taskEditor(props.store, { id });
  };

  // Scheduled now, then the rest of today's blocks, then open tasks.
  const suggestions = createMemo(() => {
    const current = session()?.task_id;
    const t = now();
    const open = store().openTasks.filter((x) => x.id !== current && !x.parent_id).flatMap((x) => (x.scheduled_at ? timesOf(x) : x)).filter((x) => !isClosed(x));
    const blocks = open
      .map((x) => ({ task: x, block: taskBlock(x) }))
      .filter((x): x is { task: Task; block: { start: number; end: number } } => !!x.block && x.block.end > t && dayOf(new Date(x.block.start), store().timezone) === dayOf(new Date(t), store().timezone))
      .sort((a, b) => a.block.start - b.block.start)
      .map((x) => x.task)
      .filter((x, i, all) => all.findIndex((o) => o.id === x.id) === i);
    const rest = open.filter((x) => !blocks.some((b) => b.id === x.id) && !x.scheduled_at);
    return [...blocks, ...rest].slice(0, 4);
  });
  const nowTask = () => {
    const first = suggestions()[0];
    const block = first && taskBlock(first);
    return block && block.start <= now() ? first : null;
  };
  // The numbered choices below the start card leave out the task it offers.
  const upNext = () => suggestions().filter((t) => t !== nowTask()).slice(0, 3);
  const offerLength = () => {
    const t = nowTask();
    const block = t && taskBlock(t);
    if (block) return `Until ${fmtTime(new Date(block.end).toISOString(), store().timeFormat, tz())}`;
    return fmtMinutes(store().focusMinutes);
  };
  // The offer card's length: "default" (the block's end or "Focus length"),
  // a preset's minutes, or AUTO_EXTEND. It applies to every start from the
  // offer: S, Pick a task and Up next.
  const [length, setLength] = createSignal("default");
  const lengths = createMemo(() => {
    const own = nowTask() && taskBlock(nowTask()!) ? 0 : store().focusMinutes;
    return [
      ["default", offerLength()] as const,
      ...PRESETS.filter((m) => m !== own).map((m) => [String(m), `${m} min`] as const),
      [AUTO_EXTEND, "Auto-extend"] as const
    ];
  });
  const chosen = () => (lengths().some(([value]) => value === length()) ? length() : "default");
  const nextLength = () => {
    const values = lengths().map(([value]) => value);
    setLength(values[(values.indexOf(chosen()) + 1) % values.length]!);
  };
  const start = (id: string | null, choice = "default") => act(async () => {
    const minutes = choice === AUTO_EXTEND ? store().focusMinutes : Number(choice) || undefined;
    const s = await props.store.startFocus(id, minutes);
    if (choice === AUTO_EXTEND && !s.auto_extend) await props.store.autoExtendFocus(s.id, true);
    if (props.id) props.nav.go("focus");
  });
  const startOffered = (id: string | null) => start(id, chosen());
  const startDefault = () => startOffered(nowTask()?.id || null);

  async function pickTask() {
    const picked = await pickRecord(props.store, "task");
    if (picked?.task_id) startOffered(picked.task_id);
  }

  // Keys while this screen is showing and nothing else has the keyboard.
  // With Focus open in more than one pane, the last one opened takes them.
  const me = {};
  keyOwners.push(me);
  onCleanup(() => keyOwners.splice(keyOwners.indexOf(me), 1));
  function onKey(e: KeyboardEvent) {
    if (!screenKey(e) || !root.isConnected || keyOwners[keyOwners.length - 1] !== me) return;
    const target = e.target as HTMLElement;
    const mod = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (!running()) {
      if (mod || e.altKey) return;
      const n = Number(e.key);
      let handled = true;
      if (n >= 1 && n <= upNext().length) startOffered(upNext()[n - 1].id);
      else if (key === "s") startDefault();
      else if (key === "l" && !session()) nextLength();
      else if (key === "p") pickTask();
      else handled = false;
      if (handled) e.preventDefault();
      return;
    }
    const onControl = !!target.closest("button, a, input, [role=switch]");
    let handled = true;
    if (mod && key === "e") finish("done_now");
    else if (mod && key === "s") openSubtaskInput();
    else if (mod || e.altKey) handled = false;
    else if (key === "e") finish(running()!.task_id ? "done" : undefined);
    else if (e.key === "+" || e.key === "=") stretch(STEP);
    else if (e.key === "-") stretch(-STEP);
    else if (key === "a") toggleAuto();
    else if (e.key === "/") { actionsByKey = true; setActionsOpen(true); }
    else if (e.key === " " && !onControl && running()!.task_id) finish("pause");
    else if (e.key === "Enter" && !onControl) editTask();
    else handled = false;
    if (handled) e.preventDefault();
  }
  document.addEventListener("keydown", onKey);
  onCleanup(() => document.removeEventListener("keydown", onKey));

  const range = () => {
    const t = timing()!;
    return fmtTimeSpan(new Date(t.from).toISOString(), new Date(t.end).toISOString(), store().timeFormat, tz());
  };
  const leftLabel = () => {
    const t = timing()!;
    const minutes = Math.ceil(Math.abs(t.left) / 60);
    if (!t.over && t.left < 60) return [fmtClock(t.left), "remaining"];
    return [fmtMinutes(minutes), t.over ? "over" : "remaining"];
  };
  const project = () => {
    const id = task()?.project_id;
    return id ? store().projects.get(id) : null;
  };

  const finishedLabel = (s: FocusSession) => (s.outcome === "finished" ? "Done" : task()?.paused_at ? "Paused" : "Stopped");

  return (
    <>
      <header><h1 class="repeats-bar">Focus</h1></header>
      <div class="focus-screen" ref={root}>
        <Show
          when={session()}
          fallback={
            <>
              <div class="focus-card focus-offer">
                <h2>{nowTask()?.title || "Focus without a task"}</h2>
                <Segmented class="focus-lengths" label="Length (L)" options={lengths()} value={chosen()} onChange={setLength} disabled={busy()} />
                <div class="footer">
                  <Button size="sm" onClick={startDefault} disabled={busy()}>Start focus <kbd>S</kbd></Button>
                  <Button size="sm" variant="ghost" onClick={pickTask} disabled={busy()}>Pick a task <kbd>P</kbd></Button>
                </div>
              </div>
              <Show when={upNext().length}>
                <Section title="Up next">
                  <For each={upNext()}>{(t, i) => (
                    <RecordRow
                      data-task-id={t.id}
                      data-ref={`task:${t.id}`}
                      onClick={() => startOffered(t.id)}
                      disabled={busy()}
                      glyph={<kbd>{i() + 1}</kbd>}
                      title={t.title}
                      when={t.scheduled_at ? fmtTime(t.scheduled_at, store().timeFormat, tz()) : fmtMinutes(t.duration_minutes)}
                    />
                  )}</For>
                </Section>
              </Show>
              <History store={props.store} nav={props.nav} />
            </>
          }
        >
          {(s) => (
            <Show
              when={!s().ended_at}
              fallback={
                <>
                  <div class="focus-card focus-offer">
                    <h2>{s().task_title || "No task"}</h2>
                    <div class="muted">{finishedLabel(s())} after {fmtClock(timing()!.elapsed)}</div>
                    <Show when={desktopKeys()}>
                      <Suspense><SessionActivity store={props.store} from={Date.parse(s().started_at)} to={Date.parse(s().ended_at!)} /></Suspense>
                    </Show>
                    <div class="footer">
                      <Show when={task()?.paused_at && s().task_id}>
                        <Button size="sm" onClick={() => start(s().task_id)} disabled={busy()}>Resume</Button>
                      </Show>
                      <Show when={suggestions()[0]}>{(next) => (
                        <Button size="sm" variant={task()?.paused_at ? "ghost" : "default"} onClick={() => start(next().id)} disabled={busy()}><span class="truncate">Next: {next().title}</span></Button>
                      )}</Show>
                      <Button size="sm" variant="ghost" onClick={() => props.nav.go("focus")}>Start another</Button>
                    </div>
                  </div>
                  <History store={props.store} nav={props.nav} />
                </>
              }
            >
              <div class="focus-card" onContextMenu={(e) => { e.preventDefault(); setActionsOpen(true); }}>
                <div class="chips">
                  <Show when={project()}>{(p) => <ProjectName project={p()} />}</Show>
                  <span class="chip">{fmtMinutes(timing()!.total)}</span>
                </div>
                <div class="title-row">
                  <Show when={s().task_id}>
                    <CheckButton done={false} label={s().task_title || "Focus"} title="Done (E)" onCheck={() => finish("done")} disabled={busy()} />
                  </Show>
                  <h2>{s().task_title || "Focus"}</h2>
                </div>
                <Progress label="Time used" value={Math.round(timing()!.fill * 100)} max={100} over={timing()!.over} />
                <div class="meta">
                  <span class={timing()!.over ? "left over" : "left"}><b>{leftLabel()[0]}</b> {leftLabel()[1]}</span>
                  <span class="range">{range()}</span>
                </div>
                <Show when={s().task_id && (subtasks().length || adding())}>
                  <div class="subtasks">
                    <For each={subtasks()}>{(sub) => (
                      <div class={isClosed(sub) ? "task done" : "task"} tabIndex={-1} data-row data-ref={`task:${sub.id}`} onClick={() => toggleSubtask(sub)}>
                        <CheckButton done={isClosed(sub)} wontDo={isWontDo(sub)} label={sub.title} disabled={busy()} onCheck={(e) => { e.stopPropagation(); toggleSubtask(sub); }} />
                        <span class="body">{sub.title}</span>
                      </div>
                    )}</For>
                    <Show when={adding()}>
                      <input
                        ref={subtaskInput}
                        type="text"
                        placeholder="Add a subtask"
                        aria-label="New subtask"
                        enterkeyhint="done"
                        value={subtaskText()}
                        onInput={(e) => setSubtaskText(e.currentTarget.value)}
                        onKeyDown={(e) => {
                          if (e.key === "Enter") { e.preventDefault(); addSubtask(); }
                          else if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setAdding(false); setSubtaskText(""); }
                        }}
                        onBlur={() => { if (!subtaskText().trim()) setAdding(false); }}
                      />
                    </Show>
                  </div>
                </Show>
                <div class="footer">
                  <Show when={s().task_id} fallback={<Button size="sm" onClick={() => finish()} disabled={busy()}>Stop <kbd>E</kbd></Button>}>
                    <Button size="sm" onClick={() => finish("done")} disabled={busy()}>{worked() ? doneLabel(worked()!, tz(), now()) : "Done"} <kbd>E</kbd></Button>
                  </Show>
                  <DropdownMenu open={extendOpen()} onOpenChange={setExtendOpen}>
                    <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })} disabled={busy() || s().planned_minutes >= MAX_MINUTES}>Extend <kbd>+</kbd></DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <For each={EXTEND_STEPS}>{(m) => <DropdownMenuItem onSelect={() => stretch(m)}>+{fmtMinutes(m)}</DropdownMenuItem>}</For>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Switch class="auto-extend" checked={!!s().auto_extend} onChange={toggleAuto} disabled={busy()} title={`Adds ${STEP} minutes each time the time runs out`}>
                    <SwitchControl size="sm"><SwitchThumb /></SwitchControl>
                    <SwitchLabel>Auto-extend <kbd>A</kbd></SwitchLabel>
                  </Switch>
                  <DropdownMenu open={actionsOpen()} onOpenChange={(open) => { if (!open) actionsByKey = false; setActionsOpen(open); }}>
                    <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })}>Actions <kbd>/</kbd></DropdownMenuTrigger>
                    <DropdownMenuContent class="focus-actions" onOpenAutoFocus={(e: Event) => { if (actionsByKey) pickFirst(e); }}>
                      <Show when={s().task_id}>
                        <DropdownMenuItem onSelect={() => finish("done")}>{worked() ? doneLabel(worked()!, tz(), now()) : "Done"}<DropdownMenuShortcut>E</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => finish("done_now")}>Done now<DropdownMenuShortcut>{MOD}E</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => finish("pause")}>Pause<DropdownMenuShortcut>Space</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </Show>
                      <DropdownMenuSub gutter={4}>
                        <DropdownMenuSubTrigger>Extend</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <For each={EXTEND_STEPS}>{(m) => <DropdownMenuItem onSelect={() => stretch(m)}>+{fmtMinutes(m)}</DropdownMenuItem>}</For>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuItem onSelect={() => stretch(-STEP)} disabled={s().planned_minutes <= 1}>Shorten by {STEP} min<DropdownMenuShortcut>-</DropdownMenuShortcut></DropdownMenuItem>
                      <DropdownMenuItem onSelect={toggleAuto}>{s().auto_extend ? "Turn off auto-extend" : "Auto-extend"}<DropdownMenuShortcut>A</DropdownMenuShortcut></DropdownMenuItem>
                      <Show when={s().task_id}>
                        <DropdownMenuSeparator />
                        <Show when={!isSubtask()}><DropdownMenuItem onSelect={openSubtaskInput}>Add subtask<DropdownMenuShortcut>{MOD}S</DropdownMenuShortcut></DropdownMenuItem></Show>
                        <DropdownMenuItem onSelect={editTask}>Edit task<DropdownMenuShortcut>Enter</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={moveToInbox}>Remove time</DropdownMenuItem>
                      </Show>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem onSelect={() => finish()}>Stop session</DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </div>
            </Show>
          )}
        </Show>
      </div>
    </>
  );
}

function History(props: { store: Store; nav: Pick<Nav, "go"> }) {
  const store = useStore(props.store);
  return (
    <Show when={store().focusHistory.length}>
      <div class="section history">
        <h2>Recent</h2>
        <div class="rows">
          <For each={store().focusHistory}>{(s) => (
            <RecordRow
              ref={(el: HTMLElement) => ownMenu(el, () => [{ label: "Open", glyph: FileText, run: () => props.nav.go(`focus/${s.id}`) }])}
              onClick={() => props.nav.go(`focus/${s.id}`)}
              icon={s.outcome === "finished" ? Check : Minus}
              title={s.task_title || "No task"}
              when={<Facts of={[fmtClock(Math.round((new Date(s.ended_at!).getTime() - new Date(s.started_at).getTime()) / 1000)), fmtRelative(s.started_at)]} />}
            />
          )}</For>
        </div>
      </div>
    </Show>
  );
}

export function focusScreen(store: Store, nav: Nav, id?: string): Screen {
  return mountScreen(() => <Focus store={store} nav={nav} id={id} />, "page focus-page");
}
