import { createSignal, createEffect, on, onCleanup, For, Show } from "solid-js";
import { mountScreen, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav, Screen } from "./shell";
import type { Report } from "../types";
import { Button } from "~/ui/button";
import { fmtDay, fmtDayMonth, fmtMinutes, fmtSecondsShort, fmtWeekday, isoDate } from "../format";

// Midnight of a YYYY-MM-DD in the device's clock.
function localDate(ymd: string): Date {
  const [y, m, d] = ymd.split("-").map(Number);
  return new Date(y, m - 1, d);
}

export function ReportView(props: { store: Store }) {
  const store = useStore(props.store);
  // Undefined means this week in the workspace's timezone; the server picks it.
  const [anchor, setAnchor] = createSignal<string | undefined>(undefined);
  const [data, setData] = createSignal<Report | null>(null);
  const [error, setError] = createSignal("");

  let generation = 0;
  createEffect(on([anchor, () => store().syncedAt], async () => {
    const mine = ++generation;
    try {
      const next = await props.store.api.report(anchor());
      if (mine === generation) { setData(next); setError(""); }
    } catch (e) {
      if (mine === generation) setError((e as Error).message);
    }
  }));
  onCleanup(() => { generation++; });

  const maxMinutes = () => Math.max(1, ...(data()?.by_day.map((d) => d.focus_minutes) || []));
  const today = () => store().today?.date || isoDate(new Date());

  return (
    <>
      <header>
        <h1>{data() ? `Week of ${fmtDayMonth(localDate(data()!.week.start))}` : "Report"}</h1>
        <div class="actions">
          <Button size="sm" variant="ghost" aria-label="Previous week" disabled={!data()} onClick={() => setAnchor(data()!.week.previous)}>‹</Button>
          <Button size="sm" variant="ghost" onClick={() => setAnchor(undefined)}>This week</Button>
          <Button size="sm" variant="ghost" aria-label="Next week" disabled={!data()} onClick={() => setAnchor(data()!.week.next)}>›</Button>
        </div>
      </header>
      <Show when={data()} fallback={<div class="empty">{error() || "Loading"}</div>}>{(r) => (
        <Show when={!r().empty} fallback={<p class="empty"><strong>Nothing recorded this week</strong><br />Focus sessions, finished tasks and routine runs show up here.</p>}>
          <div class="stats section">
            <div class="stat"><div class="v">{fmtMinutes(r().focus_minutes) || "0 min"}</div><div class="l">focused</div></div>
            <div class="stat"><div class="v">{r().flow_sessions}</div><div class="l">flow sessions (25 min+)</div></div>
            <div class="stat"><div class="v">{r().tasks_done}</div><div class="l">tasks done</div></div>
            <div class="stat"><div class="v">{r().flow_efficiency}%</div><div class="l">of work hours in flow</div></div>
            <div class="stat"><div class="v">{r().routines_finished}</div><div class="l">routines finished</div></div>
          </div>
          <section class="section">
            <h2>By day</h2>
            <div class="bars">
              <For each={r().by_day}>{(day) => (
                <div class={day.date === r().peak_day ? "bar peak" : "bar"} title={`${fmtMinutes(day.focus_minutes) || "0 min"} focused, ${day.tasks_done} done`}>
                  <span>{day.focus_minutes > 0 ? fmtMinutes(day.focus_minutes) : ""}</span>
                  <i style={{ height: `${Math.round((day.focus_minutes / maxMinutes()) * 100)}%` }} />
                  <span>{fmtWeekday(localDate(day.date))}</span>
                </div>
              )}</For>
            </div>
          </section>
          <div class="grid-2">
            <Show when={r().by_project.length}>
              <section class="section">
                <h2>By project</h2>
                <table>
                  <tbody>
                    <For each={r().by_project}>{(row) => (
                      <tr><td>{row.name}</td><td>{fmtMinutes(row.minutes) || "0 min"}</td><td class="muted">{row.tasks} {row.tasks === 1 ? "task" : "tasks"}</td></tr>
                    )}</For>
                  </tbody>
                </table>
              </section>
            </Show>
            <Show when={r().routine_runs.length}>
              <section class="section">
                <h2>Routines</h2>
                <table>
                  <tbody>
                    <For each={r().routine_runs}>{(run) => (
                      <tr><td>{run.icon} {run.name}</td><td>{fmtDay(isoDate(new Date(run.finished_at)), today())}</td><td class="muted">{fmtSecondsShort(run.actual_seconds)}</td></tr>
                    )}</For>
                  </tbody>
                </table>
              </section>
            </Show>
          </div>
        </Show>
      )}</Show>
    </>
  );
}

export function reportScreen(store: Store, _nav: Nav): Screen {
  return mountScreen(() => <ReportView store={store} />);
}
