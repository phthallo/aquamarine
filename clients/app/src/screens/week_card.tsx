import { createSignal, createEffect, createMemo, on, onCleanup, For, Show } from "solid-js";
import { useStore } from "../solid";
import type { Store } from "../store";
import type { Report } from "../types";
import { Button } from "~/ui/button";
import { Stepper } from "~/ui/stepper";
import { WidgetEmpty, WidgetFailed, WidgetHeading } from "~/ui/widget";
import { LoadState } from "./load_state";
import { fmtDay, fmtDayMonth, fmtMinutes, fmtSecondsShort, fmtWeekday, localDay } from "../format";
import { todayOf } from "../needs";
import { Facts } from "~/ui/facts";
import { dayOf } from "../zone";

// A week's focus time, finished tasks and routine runs. `detailed: false`
// leaves out the bars and tables, for a small tile.
export function WeekCard(props: { store: Store; detailed?: boolean }) {
  const store = useStore(props.store);
  // Undefined means this week in the workspace's timezone; the server picks it.
  const [anchor, setAnchor] = createSignal<string | undefined>(undefined);
  const [data, setData] = createSignal<Report | null>(null);
  const [failed, setFailed] = createSignal(false);

  let generation = 0;
  async function load() {
    const mine = ++generation;
    try {
      const next = await props.store.api.report(anchor());
      if (mine === generation) { setData(next); setFailed(false); }
    } catch {
      if (mine === generation) setFailed(true);
    }
  }
  // A memo, as `on` reruns whenever an accessor's sources change, and this one reads store().
  const syncedAt = createMemo(() => store().syncedAt?.getTime());
  createEffect(on([anchor, syncedAt], load));
  onCleanup(() => { generation++; });

  const maxMinutes = () => Math.max(1, ...(data()?.by_day.map((d) => d.focus_minutes) || []));
  const today = () => todayOf(store());

  return (
    <>
      <div class="week-nav">
        {/* The one header: the week shown, which goes back to this week when it is another. */}
        <Stepper unit="week" disabled={!data()} onStep={(d) => setAnchor(d < 0 ? data()!.week.previous : data()!.week.next)}>
          <Button size="sm" variant="ghost" disabled={anchor() === undefined} title={anchor() === undefined ? undefined : "Back to this week"} onClick={() => setAnchor(undefined)}>
            <span>{anchor() === undefined || !data() ? "This week" : `Week of ${fmtDayMonth(localDay(data()!.week.start))}`}</span>
          </Button>
        </Stepper>
      </div>
      <Show when={data()} fallback={<Show when={failed()} fallback={<LoadState retry={load} />}><WidgetFailed text="The week report didn't load" retry={load} /></Show>}>{(r) => (
        <Show when={!r().empty} fallback={<WidgetEmpty text="Nothing recorded. Finished tasks and focus sessions show here." />}>
          <dl class="week-figures">
            <div><dt>Time in focus sessions</dt><dd>{fmtMinutes(r().focus_minutes) || "0 min"}</dd></div>
            <div><dt>Sessions of 25 min or more</dt><dd>{r().flow_sessions}</dd></div>
            <div><dt>Tasks done</dt><dd>{r().tasks_done}</dd></div>
            <div><dt>Work hours spent in focus sessions</dt><dd>{r().flow_efficiency}%</dd></div>
            <Show when={r().unended_sessions}>
              <div><dt>Sessions never ended, not counted</dt><dd>{r().unended_sessions}</dd></div>
            </Show>
            <div><dt>Routines finished</dt><dd>{r().routines_finished}</dd></div>
          </dl>
          <Show when={props.detailed !== false}>
          <section class="section">
            <WidgetHeading>By day</WidgetHeading>
            <div class="bars">
              <For each={r().by_day}>{(day) => (
                <div class={day.date === r().peak_day ? "bar peak" : "bar"} title={`${fmtMinutes(day.focus_minutes) || "0 min"} focused, ${day.tasks_done} done`}>
                  <span>{day.focus_minutes > 0 ? fmtMinutes(day.focus_minutes) : ""}</span>
                  <i style={{ height: `${Math.round((day.focus_minutes / maxMinutes()) * 100)}%` }} />
                  <span>{fmtWeekday(localDay(day.date))}</span>
                </div>
              )}</For>
            </div>
          </section>
          <div class="grid-2">
            <Show when={r().by_project.length}>
              <section class="section">
                <WidgetHeading>By project</WidgetHeading>
                <table>
                  <tbody>
                    <For each={r().by_project}>{(row) => (
                      <tr><td>{row.name}</td><td>{fmtMinutes(row.minutes) || "0 min"}</td><td class="muted"><Facts of={[row.keyword && `#${row.keyword}`, row.archived && "Archived", `${row.tasks} ${row.tasks === 1 ? "task" : "tasks"}`]} /></td></tr>
                    )}</For>
                  </tbody>
                </table>
              </section>
            </Show>
            <Show when={r().routine_runs.length}>
              <section class="section">
                <WidgetHeading>Routines</WidgetHeading>
                <table>
                  <tbody>
                    <For each={r().routine_runs}>{(run) => (
                      <tr><td>{run.icon} {run.name}</td><td>{fmtDay(dayOf(new Date(run.finished_at), store().timezone), today())}</td><td class="muted">{fmtSecondsShort(run.actual_seconds)}</td></tr>
                    )}</For>
                  </tbody>
                </table>
              </section>
            </Show>
          </div>
          </Show>
        </Show>
      )}</Show>
    </>
  );
}
