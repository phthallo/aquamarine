import { createSignal, createMemo, onCleanup, onMount, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { FocusSession } from "../types";
import { Button } from "~/ui/button";
import { attempt } from "../notify";
import { fmtClock, fmtRelative } from "../format";
import { pickRecord } from "./widgets";

// A focus session: a countdown against the planned minutes that keeps
// counting past zero, as the web timer does. Without an id the screen shows
// the running session, or offers to start one; with an id, that session.
export function Focus(props: { store: Store; nav: Pick<Nav, "go">; id?: string }) {
  const store = useStore(props.store);
  const [now, setNow] = createSignal(Date.now());
  const [busy, setBusy] = createSignal(false);
  const tick = setInterval(() => setNow(Date.now()), 1000);
  onCleanup(() => clearInterval(tick));

  const session = (): FocusSession | null => (props.id ? store().focusSessions.get(props.id) : store().runningFocus) || null;
  onMount(() => {
    if (props.id && !props.store.focusSessions.has(props.id)) attempt(() => props.store.loadFocusSession(props.id!));
  });

  async function act(call: () => Promise<unknown>) {
    if (busy()) return;
    setBusy(true);
    await attempt(call);
    setBusy(false);
  }

  async function pickTask() {
    const picked = await pickRecord(props.store, "task");
    if (picked?.task_id) await act(() => props.store.startFocus(picked.task_id!));
  }

  const timing = createMemo(() => {
    const s = session();
    if (!s) return null;
    const started = new Date(s.started_at).getTime();
    const end = s.ended_at ? new Date(s.ended_at).getTime() : now();
    const elapsed = Math.max(0, Math.floor((end - started) / 1000));
    const total = s.planned_minutes * 60;
    const left = total - elapsed;
    return { elapsed, left, over: left < 0, fill: Math.min(100, (elapsed / total) * 100) };
  });

  return (
    <div class="focus">
      <Show
        when={session()}
        fallback={
          <>
            <div class="step-icon">◎</div>
            <div class="step-name">Focus</div>
            <div class="pace">A task's duration sets the timer, else {props.store.pref("focus_minutes") || 25} minutes.</div>
            <div class="controls">
              <Button size="lg" onClick={pickTask} disabled={busy()}>Pick a task</Button>
              <Button variant="outline" onClick={() => act(() => props.store.startFocus(null))} disabled={busy()}>Start without a task</Button>
            </div>
            <History store={props.store} nav={props.nav} />
          </>
        }
      >
        {(s) => (
          <Show
            when={!s().ended_at}
            fallback={
              <>
                <div class="step-icon">{s().outcome === "finished" ? "✓" : "–"}</div>
                <div class="finished">{s().outcome === "finished" ? "Done" : "Stopped"}</div>
                <div class="pace">{s().task_title || "No task"}, {fmtClock(timing()!.elapsed)} in total</div>
                <div class="controls"><Button onClick={() => props.nav.go("focus")}>Start another</Button></div>
                <History store={props.store} nav={props.nav} />
              </>
            }
          >
            <div class="step-icon">◎</div>
            <div class="step-name">{s().task_title || "Focus"}</div>
            <div class={timing()!.over ? "clock over" : "clock"}>{fmtClock(timing()!.left)}</div>
            <div class="pace">{s().planned_minutes} min planned</div>
            <div class="bar-track"><div class={timing()!.over ? "bar-fill over" : "bar-fill"} style={{ width: `${timing()!.fill}%` }} /></div>
            <div class="controls">
              <Button variant="outline" onClick={() => act(() => props.store.stretchFocus(s().id, 5))} disabled={busy()}>+5</Button>
              <Button variant="outline" onClick={() => act(() => props.store.stretchFocus(s().id, -5))} disabled={busy()}>-5</Button>
              <Show when={s().task_id}>
                <Button size="lg" onClick={() => act(() => props.store.finishFocus(s().id, "finished", "done"))} disabled={busy()}>Done</Button>
                <Button variant="outline" onClick={() => act(() => props.store.finishFocus(s().id, "stopped", "pause"))} disabled={busy()} title="Stop and pause the task">Pause task</Button>
              </Show>
              <Button variant="ghost" onClick={() => act(() => props.store.finishFocus(s().id, "stopped"))} disabled={busy()}>Stop</Button>
            </div>
          </Show>
        )}
      </Show>
    </div>
  );
}

function History(props: { store: Store; nav: Pick<Nav, "go"> }) {
  const store = useStore(props.store);
  return (
    <Show when={store().focusHistory.length}>
      <div class="history">
        <For each={store().focusHistory}>{(s) => (
          <button class="row" onClick={() => props.nav.go(`focus/${s.id}`)}>
            <span>{s.outcome === "finished" ? "✓" : "–"}</span>
            <span class="n">{s.task_title || "No task"}</span>
            <span class="dur">{fmtClock(Math.round((new Date(s.ended_at!).getTime() - new Date(s.started_at).getTime()) / 1000))} · {fmtRelative(s.started_at)}</span>
          </button>
        )}</For>
      </div>
    </Show>
  );
}

export function focusScreen(store: Store, nav: Nav, id?: string): Screen {
  return mountScreen(() => <Focus store={store} nav={nav} id={id} />);
}
