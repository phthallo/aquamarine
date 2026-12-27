import { createResource, createSignal, For, Show, type JSX } from "solid-js";
import type { Store } from "../store";
import { mountScreen } from "../solid";
import "../styles/server_stats.css";
import { Segmented } from "~/ui/segmented";
import { Button } from "~/ui/button";
import { fmtDay, fmtRelative } from "../format";
import { ApiError } from "../api";
import { LaunchListGroup } from "./server_stats_launch";
import { AccessRequests, SignupsSwitch, useSignups } from "./server_stats_requests";
import { Crashes } from "./server_stats_crashes";
import { Row } from "./settings/row";
import type { AdminStats, RecurringJob } from "../types";

// Server stats, for the people who run this server
// (AQUAMARINE_OPERATOR_EMAILS): counts and scrubbed crash reports only. A
// breakdown count under the server's `small_count` arrives as null and
// shows as "under" that.

type Range = "30" | "90" | "365";
const RANGES: [Range, string][] = [["30", "30 days"], ["90", "90 days"], ["365", "Year"]];

const percent = (r: { cohort: number; retained: number } | null) =>
  r ? `${Math.round((r.retained / r.cohort) * 100)}%` : null;
const count = (n: number) => n.toLocaleString();

type Day = { day: string; signups: number; daily_active: number };

// The server sends only the days it has rows for, so every day of the range
// gets a bar, with the missing ones at zero. The server always writes a row
// for its own today, so the range ends at the last row.
function rangeDays(days: Day[], range: number): Day[] {
  const byDay = new Map(days.map((d) => [d.day, d]));
  const end = Date.parse(`${days.at(-1)?.day ?? new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  return Array.from({ length: range }, (_, i) => {
    const day = new Date(end - (range - 1 - i) * 86_400_000).toISOString().slice(0, 10);
    return byDay.get(day) ?? { day, signups: 0, daily_active: 0 };
  });
}

function Signups(props: { stats: AdminStats; range: number; control: JSX.Element }) {
  const days = () => rangeDays(props.stats.days, props.range);
  const peak = () => days().reduce((top, d) => (d.signups > top.signups ? d : top), days()[0]);
  const max = () => Math.max(1, peak().signups);
  const summary = () => peak().signups
    ? `Sign-ups per day over ${props.range} days, most on ${fmtDay(peak().day)}: ${count(peak().signups)}`
    : `No sign-ups in the last ${props.range} days`;
  return (
    <section class="stats-focus" aria-label="Sign-ups per day">
      <div class="stats-head">
        <p class="stats-total"><strong>{count(props.stats.signups)}</strong> sign-up{props.stats.signups === 1 ? "" : "s"}</p>
        {props.control}
      </div>
      <div class="stats-bars" role="img" aria-label={summary()} style={{ "--days": days().length }}>
        <For each={days()}>{(d) => (
          <i title={`${d.day}: ${count(d.signups)} sign-up${d.signups === 1 ? "" : "s"}, ${count(d.daily_active)} active`}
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
      <div><dt>Active today</dt><dd>{count(today()?.daily_active ?? 0)}</dd></div>
      <div><dt>This week</dt><dd>{count(props.stats.weekly_active)}</dd></div>
      <div><dt>This month</dt><dd>{count(props.stats.monthly_active)}</dd></div>
      <div class="muted"><dt>Back after a week</dt><dd>{week1() ?? `Hidden: under ${small()} sign-ups`}</dd></div>
      <div class="muted"><dt>Back after four weeks</dt><dd>{week4() ?? `Hidden: under ${small()} sign-ups`}</dd></div>
    </dl>
  );
}

function Platforms(props: { stats: AdminStats }) {
  const cells = () => Object.entries(props.stats.days.at(-1)?.active_by_platform ?? {});
  return (
    <Show when={cells().length}>
      <p class="muted stats-line">
        Today by platform: <For each={cells()}>{([name, n], i) => (
          <>{i() ? ", " : ""}{name} {n === null ? `under ${props.stats.small_count}` : count(n)}</>
        )}</For>
      </p>
    </Show>
  );
}

const LAST_TRY = {
  error: "last try ended with an error",
  timeout: "last try took too long",
  panic: "last try crashed",
  interrupted: "last try was cut off when the server stopped",
};

function jobHint(job: RecurringJob) {
  const worked = job.last_succeeded_at ? `Last worked ${fmtRelative(job.last_succeeded_at)}` : "No success recorded yet";
  return job.stopped && job.last_failure ? `${worked}, ${LAST_TRY[job.last_failure]}` : worked;
}

function RecurringJobs(props: { jobs: RecurringJob[] }) {
  const stopped = () => props.jobs.filter((j) => j.stopped);
  return (
    <Show when={props.jobs.length}>
      <div class="group">
        <h2>Recurring jobs</h2>
        <For each={[...stopped(), ...props.jobs.filter((j) => !j.stopped)]}>{(job) => (
          <Row label={job.name} hint={jobHint(job)}>
            <Show when={job.stopped}><span class="chip danger">Stopped</span></Show>
          </Row>
        )}</For>
      </div>
    </Show>
  );
}

// Requests to act on first, then the numbers, then the settings.
function ServerStats(props: { store: Store }) {
  const [range, setRange] = createSignal<Range>("30");
  // Keeps the range the data is for, so the chart doesn't pad the old range's
  // days to the new one while the new data loads.
  const [stats, { refetch }] = createResource(range, async (r) => ({ ...(await props.store.api.adminStats(Number(r))), range: Number(r) }));
  const notOperator = () => stats.error instanceof ApiError && stats.error.status === 404;
  const signups = useSignups(props.store);
  return (
    <>
      <header><h1 class="repeats-bar">Server stats</h1></header>
      <Show when={!notOperator()} fallback={<p class="muted">Server stats are only for the people who run this server.</p>}>
        <div class="settings server-stats">
          <AccessRequests signups={signups} />
          <div class="group stats-activity">
            <Show when={!stats.error} fallback={<p class="muted">Server stats didn't load. <Button variant="link" onClick={refetch}>Try again</Button></p>}>
              <Show when={stats()} fallback={<p class="muted">Loading</p>}>
                {(s) => (
                  <>
                    <Signups stats={s()} range={s().range} control={<Segmented label="Range" options={RANGES} value={range()} onChange={setRange} />} />
                    <Active stats={s()} />
                    <Platforms stats={s()} />
                    <p class="muted stats-line">
                      {count(s().sealed_workspaces)} workspace{s().sealed_workspaces === 1 ? "" : "s"} with encrypted notes
                    </p>
                  </>
                )}
              </Show>
            </Show>
          </div>
          <Crashes store={props.store} consent={stats.error ? undefined : stats()?.consent} />
          <Show when={!stats.error && stats()}>{(s) => <RecurringJobs jobs={s().recurring ?? []} />}</Show>
          <SignupsSwitch signups={signups} />
          <LaunchListGroup store={props.store} />
        </div>
      </Show>
    </>
  );
}

export function serverStatsScreen(store: Store) {
  return mountScreen(() => <ServerStats store={store} />, "page server-stats-page");
}
