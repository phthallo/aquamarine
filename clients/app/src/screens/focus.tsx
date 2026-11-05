import { createSignal, createMemo, createEffect, on, onCleanup, onMount, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import { FOCUS_MINUTES, taskBlock, type Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { FocusSession, FocusThen, Task } from "../types";
import { Button, buttonVariants } from "~/ui/button";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuShortcut,
  DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger
} from "~/ui/dropdown-menu";
import { attempt } from "../notify";
import { fmtClock, fmtMinutes, fmtRelative, fmtTime } from "../format";
import { screenKey } from "../keys";
import { Section } from "./today";
import { pickRecord } from "./widgets";
import { taskEditor } from "./task_editor";

const EXTEND_STEPS = [5, 10, 15, 30, 60, 120];
// What + and - on the keyboard, and auto-extend, add or take away.
const STEP = 15;
const MAX_MINUTES = 240;
const keyOwners: object[] = [];

const isMac = typeof navigator !== "undefined" && /Mac|iPhone|iPad/.test(navigator.platform);
const MOD = isMac ? "⌘" : "Ctrl+";

// A focus session: a card with the task, its block's time range, the time
// left and its subtasks. Without an id the screen shows the running
// session, or offers the task scheduled now; with an id, that session.
export function Focus(props: { store: Store; nav: Pick<Nav, "go">; id?: string }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  const [actionsOpen, setActionsOpen] = createSignal(false);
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
    const at = s.ended_at ? Date.parse(s.ended_at) : now();
    const left = Math.round((end - at) / 1000);
    return {
      from, end, left, over: left < 0,
      elapsed: Math.max(0, Math.floor((at - started) / 1000)),
      total: Math.round((end - from) / 60000),
      fill: Math.min(1, Math.max(0, (at - from) / (end - from)))
    };
  });

  // Auto-extend adds time when the planned time runs out, until the cap.
  createEffect(on(timing, (t) => {
    const s = session();
    if (!s || s.ended_at || !s.auto_extend || !t || t.left > 0 || s.planned_minutes >= MAX_MINUTES || busy()) return;
    act(() => props.store.stretchFocus(s.id, STEP));
  }));

  // Subtasks are not in the store's map; they load with the task.
  const [subtasks, setSubtasks] = createSignal<Task[]>([]);
  const [adding, setAdding] = createSignal(false);
  const [subtaskText, setSubtaskText] = createSignal("");
  createEffect(on(() => session()?.task_id, (id) => {
    setSubtasks([]);
    if (id) props.store.api.task(id).then((full) => { if (session()?.task_id === id) setSubtasks(full.subtasks || []); }).catch(() => {});
  }));

  function toggleSubtask(sub: Task) {
    act(async () => {
      const next = sub.status === "done" ? await props.store.reopenTask(sub.id) : await props.store.completeTask(sub.id);
      const list = subtasks().map((x) => (x.id === sub.id ? { ...x, status: next.status, completed_at: next.completed_at } : x));
      setSubtasks(list);
      // Checking off the last subtask completes the task.
      const s = session();
      if (s && !s.ended_at && list.every((x) => x.status === "done")) await props.store.finishFocus(s.id, "finished", "done");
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
    setAdding(true);
    queueMicrotask(() => subtaskInput?.focus());
  }

  const running = () => {
    const s = session();
    return s && !s.ended_at ? s : null;
  };
  const finish = (then?: FocusThen) => {
    const s = running();
    if (s) act(() => props.store.finishFocus(s.id, then === "pause" || !then ? "stopped" : "finished", then));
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
    const open = store().openTasks.filter((x) => x.id !== current && !x.parent_id);
    const blocks = open
      .map((x) => ({ task: x, block: taskBlock(x) }))
      .filter((x): x is { task: Task; block: { start: number; end: number } } => !!x.block && x.block.end > t && new Date(x.block.start).toDateString() === new Date(t).toDateString())
      .sort((a, b) => a.block.start - b.block.start)
      .map((x) => x.task);
    const rest = open.filter((x) => !blocks.includes(x) && !x.scheduled_at);
    return [...blocks, ...rest].slice(0, 4);
  });
  const nowTask = () => {
    const first = suggestions()[0];
    const block = first && taskBlock(first);
    return block && block.start <= now() ? first : null;
  };
  // The numbered choices below the start card leave out the task it offers.
  const upNext = () => suggestions().filter((t) => t !== nowTask()).slice(0, 3);
  const start = (id: string | null) => act(async () => { await props.store.startFocus(id); if (props.id) props.nav.go("focus"); });
  const startDefault = () => start(nowTask()?.id || null);

  async function pickTask() {
    const picked = await pickRecord(props.store, "task");
    if (picked?.task_id) start(picked.task_id);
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
      if (n >= 1 && n <= upNext().length) start(upNext()[n - 1].id);
      else if (key === "s") startDefault();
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
    else if (e.key === "/") setActionsOpen(true);
    else if (e.key === " " && !onControl && running()!.task_id) finish("pause");
    else if (e.key === "Enter" && !onControl) editTask();
    else handled = false;
    if (handled) e.preventDefault();
  }
  document.addEventListener("keydown", onKey);
  onCleanup(() => document.removeEventListener("keydown", onKey));

  const range = () => {
    const t = timing()!;
    const fmt = store().timeFormat;
    return `${fmtTime(new Date(t.from).toISOString(), fmt)} – ${fmtTime(new Date(t.end).toISOString(), fmt)}`;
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
  const offerLength = () => {
    const t = nowTask();
    const block = t && taskBlock(t);
    if (block) return `Until ${fmtTime(new Date(block.end).toISOString(), store().timeFormat)}`;
    return fmtMinutes(FOCUS_MINUTES);
  };

  const finishedLabel = (s: FocusSession) => (s.outcome === "finished" ? "Done" : task()?.paused_at ? "Paused" : "Stopped");

  return (
    <>
      <header><h1>Focus</h1></header>
      <div class="focus-screen" ref={root}>
        <Show
          when={session()}
          fallback={
            <>
              <div class="focus-card focus-offer">
                <div class="eyebrow">{nowTask() ? "Scheduled now" : "Nothing scheduled now"}</div>
                <h2>{nowTask()?.title || "Focus without a task"}</h2>
                <div class="muted">{offerLength()}</div>
                <div class="footer">
                  <Button size="sm" onClick={startDefault} disabled={busy()}>Start focus <kbd>S</kbd></Button>
                  <Button size="sm" variant="ghost" onClick={pickTask} disabled={busy()}>Pick a task <kbd>P</kbd></Button>
                </div>
              </div>
              <Show when={upNext().length}>
                <Section title="Up next">
                  <For each={upNext()}>{(t, i) => (
                    <button type="button" class="page-row" data-task-id={t.id} onClick={() => start(t.id)} disabled={busy()}>
                      <kbd>{i() + 1}</kbd>
                      <span class="title">{t.title}</span>
                      <span class="when">{t.scheduled_at ? fmtTime(t.scheduled_at, store().timeFormat) : fmtMinutes(t.duration_minutes)}</span>
                    </button>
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
                    <div class="eyebrow">{finishedLabel(s())}</div>
                    <h2>{s().task_title || "No task"}</h2>
                    <div class="muted">{fmtClock(timing()!.elapsed)} in total</div>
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
                  <span class={project()?.color ? `chip proj c-${project()!.color}` : "chip"}>{project()?.name || (s().task_id ? "Task" : "Focus")}</span>
                  <span class="chip">{fmtMinutes(timing()!.total)}</span>
                  <Show when={timing()!.over}><span class="chip danger">Overdue</span></Show>
                  <Show when={s().auto_extend}><span class="chip">Auto-extend</span></Show>
                </div>
                <div class="title-row">
                  <Show when={s().task_id}>
                    <button type="button" class="check-btn" aria-label="Complete" title="Complete (E)" onClick={() => finish("done")} disabled={busy()} />
                  </Show>
                  <h2>{s().task_title || "Focus"}</h2>
                </div>
                <div class="bar-track" role="progressbar" aria-label="Time used" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(timing()!.fill * 100)}>
                  <div class={timing()!.over ? "bar-fill over" : "bar-fill"} style={{ transform: `scaleX(${timing()!.fill})` }} />
                </div>
                <div class="meta">
                  <span class={timing()!.over ? "left over" : "left"}><b>{leftLabel()[0]}</b> {leftLabel()[1]}</span>
                  <span class="range">{range()}</span>
                </div>
                <Show when={s().task_id && (subtasks().length || adding())}>
                  <div class="subtasks">
                    <For each={subtasks()}>{(sub) => (
                      <div class={sub.status === "done" ? "task done" : "task"} tabIndex={-1} data-row onClick={() => toggleSubtask(sub)}>
                        <button type="button" class={sub.status === "done" ? "check-btn on" : "check-btn"} aria-label={sub.status === "done" ? `Reopen ${sub.title}` : `Complete ${sub.title}`} disabled={busy()} onClick={(e) => { e.stopPropagation(); toggleSubtask(sub); }}>{sub.status === "done" ? "✓" : ""}</button>
                        <span class="body">{sub.title}</span>
                      </div>
                    )}</For>
                    <Show when={adding()}>
                      <input
                        ref={subtaskInput}
                        type="text"
                        placeholder="Add a subtask"
                        aria-label="New subtask"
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
                    <Button size="sm" onClick={() => finish("done")} disabled={busy()}>Complete <kbd>E</kbd></Button>
                  </Show>
                  <DropdownMenu open={extendOpen()} onOpenChange={setExtendOpen}>
                    <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })} disabled={busy() || s().planned_minutes >= MAX_MINUTES}>Extend <kbd>+</kbd></DropdownMenuTrigger>
                    <DropdownMenuContent>
                      <For each={EXTEND_STEPS}>{(m) => <DropdownMenuItem onSelect={() => stretch(m)}>+{fmtMinutes(m)}</DropdownMenuItem>}</For>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Switch class="auto-extend" checked={!!s().auto_extend} onChange={toggleAuto} disabled={busy()} title={`Adds ${STEP} minutes each time the time runs out`}>
                    <SwitchControl class="h-5 w-9"><SwitchThumb class="size-4 data-[checked]:translate-x-4" /></SwitchControl>
                    <SwitchLabel>Auto-extend <kbd>A</kbd></SwitchLabel>
                  </Switch>
                  <DropdownMenu open={actionsOpen()} onOpenChange={setActionsOpen}>
                    <DropdownMenuTrigger as="button" type="button" class={buttonVariants({ variant: "ghost", size: "sm" })}>Actions <kbd>/</kbd></DropdownMenuTrigger>
                    <DropdownMenuContent class="focus-actions">
                      <Show when={s().task_id}>
                        <DropdownMenuItem onSelect={() => finish("done")}>Complete<DropdownMenuShortcut>E</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => finish("done_now")}>Complete now<DropdownMenuShortcut>{MOD}E</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={() => finish("pause")}>Pause<DropdownMenuShortcut>Space</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuSeparator />
                      </Show>
                      <DropdownMenuSub overlap gutter={4}>
                        <DropdownMenuSubTrigger>Extend</DropdownMenuSubTrigger>
                        <DropdownMenuSubContent>
                          <For each={EXTEND_STEPS}>{(m) => <DropdownMenuItem onSelect={() => stretch(m)}>+{fmtMinutes(m)}</DropdownMenuItem>}</For>
                        </DropdownMenuSubContent>
                      </DropdownMenuSub>
                      <DropdownMenuItem onSelect={() => stretch(-STEP)} disabled={s().planned_minutes <= 1}>Shorten by {STEP} min<DropdownMenuShortcut>-</DropdownMenuShortcut></DropdownMenuItem>
                      <DropdownMenuItem onSelect={toggleAuto}>{s().auto_extend ? "Turn off auto-extend" : "Auto-extend"}<DropdownMenuShortcut>A</DropdownMenuShortcut></DropdownMenuItem>
                      <Show when={s().task_id}>
                        <DropdownMenuSeparator />
                        <DropdownMenuItem onSelect={openSubtaskInput}>Add subtask<DropdownMenuShortcut>{MOD}S</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={editTask}>Edit task<DropdownMenuShortcut>Enter</DropdownMenuShortcut></DropdownMenuItem>
                        <DropdownMenuItem onSelect={moveToInbox}>Move to inbox</DropdownMenuItem>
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
            <button type="button" class="page-row" onClick={() => props.nav.go(`focus/${s.id}`)}>
              <span class="icon">{s.outcome === "finished" ? "✓" : "–"}</span>
              <span class="title">{s.task_title || "No task"}</span>
              <span class="when">{fmtClock(Math.round((new Date(s.ended_at!).getTime() - new Date(s.started_at).getTime()) / 1000))} · {fmtRelative(s.started_at)}</span>
            </button>
          )}</For>
        </div>
      </div>
    </Show>
  );
}

export function focusScreen(store: Store, nav: Nav, id?: string): Screen {
  return mountScreen(() => <Focus store={store} nav={nav} id={id} />, "page focus-page");
}
