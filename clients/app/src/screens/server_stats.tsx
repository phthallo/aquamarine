import { createResource, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import { mountScreen } from "../solid";
import { Segmented } from "~/ui/segmented";
import { fmtRelative } from "../format";
import type { AdminStats, CrashGroup } from "../types";

// Server stats, for the people who run this server
// (AQUAMARINE_OPERATOR_EMAILS): counts and scrubbed crash reports only. A
// breakdown count under the server's `small_count` arrives as null and
// shows as "fewer than" that.

type Range = "30" | "90" | "365";
const RANGES: [Range, string][] = [["30", "30 days"], ["90", "90 days"], ["365", "Year"]];

const percent = (r: { cohort: number; retained: number } | null) =>
  r ? `${Math.round((r.retained / r.cohort) * 100)}%` : null;

function Signups(props: { stats: AdminStats }) {
  const max = () => Math.max(1, ...props.stats.days.map((d) => d.signups));
  return (
    <section class="stats-focus" aria-label="Sign-ups per day">
      <p class="stats-total"><strong>{props.stats.signups}</strong> sign-ups</p>
      <div class="stats-bars" style={{ "--days": props.stats.days.length }}>
        <For each={props.stats.days}>{(d) => (
          <i title={`${d.day}: ${d.signups} sign-up${d.signups === 1 ? "" : "s"}, ${d.daily_active} active`}
            style={{ height: `${Math.round((d.signups / max()) * 100)}%` }} />
        )}</For>
      </div>
    </section>
  );
}

function Active(props: { stats: AdminStats }) {
  const today = () => props.stats.days.at(-1);
  const small = () => props.stats.small_count;
  const week1 = () => percent(props.stats.retention_week_1);
  const week4 = () => percent(props.stats.retention_week_4);
  return (
    <dl class="stats-row">
      <div><dt>Active today</dt><dd>{today()?.daily_active ?? 0}</dd></div>
      <div><dt>This week</dt><dd>{props.stats.weekly_active}</dd></div>
      <div><dt>This month</dt><dd>{props.stats.monthly_active}</dd></div>
      <div class="muted"><dt>Back after a week</dt><dd>{week1() ?? `fewer than ${small()} sign-ups`}</dd></div>
      <div class="muted"><dt>Back after four weeks</dt><dd>{week4() ?? `fewer than ${small()} sign-ups`}</dd></div>
    </dl>
  );
}

function Platforms(props: { stats: AdminStats }) {
  const cells = () => Object.entries(props.stats.days.at(-1)?.active_by_platform ?? {});
  return (
    <Show when={cells().length}>
      <p class="muted stats-line">
        Today by platform: <For each={cells()}>{([name, n], i) => (
          <>{i() ? ", " : ""}{name} {n ?? `fewer than ${props.stats.small_count}`}</>
        )}</For>
      </p>
    </Show>
  );
}

function Crash(props: { store: Store; group: CrashGroup }) {
  const [open, setOpen] = createSignal(false);
  const [sample] = createResource(() => open() && props.group.fingerprint, (f) => props.store.api.adminCrash(f));
  const top = () => props.group.top_frame;
  return (
    <li>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <span class="name">{props.group.error_name}</span>
          <Show when={top()}><span class="id"> {top()!.function} · {top()!.file}:{top()!.line}</span></Show>
          <span class="muted"> {props.group.reports} · {fmtRelative(props.group.last_seen)} · {props.group.versions.join(", ")}</span>
        </summary>
        <Show when={sample()} fallback={<p class="muted">Loading</p>}>
          <pre>{JSON.stringify(sample(), null, 2)}</pre>
        </Show>
      </details>
    </li>
  );
}

function ServerStats(props: { store: Store }) {
  const [range, setRange] = createSignal<Range>("30");
  const [stats] = createResource(range, (r) => props.store.api.adminStats(Number(r)));
  const [crashes] = createResource(() => props.store.api.adminCrashes());
  return (
    <>
      <header>
        <h1>Server stats</h1>
        <div class="actions">
          <Segmented label="Range" options={RANGES} value={range()} onChange={setRange} />
        </div>
      </header>
      <Show when={!stats.error} fallback={<p class="muted">Server stats are only for the people who run this server.</p>}>
        <Show when={stats()} fallback={<p class="muted">Loading</p>}>
          {(s) => (
            <div class="server-stats">
              <Signups stats={s()} />
              <Active stats={s()} />
              <Platforms stats={s()} />
              <section>
                <h2>Crashes</h2>
                <Show when={crashes()?.groups.length} fallback={<p class="muted">No crash reports in the last 30 days.</p>}>
                  <ol class="failure-log stats-crashes">
                    <For each={crashes()!.groups}>{(g) => <Crash store={props.store} group={g} />}</For>
                  </ol>
                </Show>
              </section>
              <p class="muted stats-line">
                {s().sealed_workspaces} workspace{s().sealed_workspaces === 1 ? "" : "s"} with encrypted notes ·
                crash reports on for {s().consent.granted}, off for {s().consent.declined}, not asked {s().consent.unasked}
              </p>
            </div>
          )}
        </Show>
      </Show>
    </>
  );
}

export function serverStatsScreen(store: Store) {
  return mountScreen(() => <ServerStats store={store} />, "page server-stats-page");
}
