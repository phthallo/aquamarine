import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { mountScreen } from "../solid";
import { Segmented } from "~/ui/segmented";
import { Button } from "~/ui/button";
import { fmtDay, fmtRelative } from "../format";
import { ApiError } from "../api";
import { attempt, deleteNote, undoNote, undoWindow } from "../notify";
import { SwitchRow } from "./settings/row";
import { LaunchListGroup } from "./server_stats_launch";
import type { AccessRequest, AdminSignups, AdminStats, CrashGroup } from "../types";

// Whether sign-ups are open, and the requests for an account sent while
// they are closed. Approve and Dismiss send nothing to the address.
function SignUpRequests(props: { store: Store }) {
  const [data, setData] = createSignal<AdminSignups | null>(null);
  const [hidden, setHidden] = createSignal<string[]>([]);
  void attempt(async () => setData(await props.store.api.adminSignups()));
  const requests = () => (data()?.requests ?? []).filter((r) => !hidden().includes(r.id));
  const waiting = () => requests().filter((r) => !r.approved_at).length;
  const patch = (id: string, change: Partial<AccessRequest>) => {
    const d = data();
    if (d) setData({ ...d, requests: d.requests.map((r) => (r.id === id ? { ...r, ...change } : r)) });
  };

  async function setOpen(open: boolean) {
    const d = data();
    if (!d) return;
    setData({ ...d, open });
    if (!(await attempt(() => props.store.api.setSignupsOpen(open)))) setData({ ...d, open: !open });
  }

  async function approve(r: AccessRequest, approved: boolean) {
    if (!(await attempt(() => props.store.api.approveAccessRequest(r.id, approved)))) return;
    patch(r.id, { approved_at: approved ? new Date().toISOString() : null });
    if (approved) undoNote(`Approved ${r.email}`, async () => {
      await props.store.api.approveAccessRequest(r.id, false);
      patch(r.id, { approved_at: null });
    });
  }

  // Held back until the Undo window ends, as other deletes are.
  const held = new Map<string, () => Promise<void>>();
  function dismiss(r: AccessRequest) {
    let settle!: () => void;
    const settled = new Promise<void>((done) => (settle = done));
    const current = () => held.get(r.id) === commit;
    const show = () => setHidden(hidden().filter((id) => id !== r.id));
    const commit = async () => {
      if (!current()) return;
      held.delete(r.id);
      settle();
      if (await attempt(() => props.store.api.dismissAccessRequest(r.id))) {
        const d = data();
        if (d) setData({ ...d, requests: d.requests.filter((x) => x.id !== r.id) });
      }
      show();
    };
    held.set(r.id, commit);
    setHidden([...hidden(), r.id]);
    void undoWindow().then(commit);
    deleteNote(`${r.approved_at ? "Removed" : "Dismissed"} ${r.email}`, {
      undo: () => {
        if (!current()) throw new Error("It was already dismissed, so it can't be brought back.");
        held.delete(r.id);
        settle();
        show();
      },
      settled
    });
  }
  onCleanup(() => { for (const commit of [...held.values()]) void commit(); });

  const hint = (r: AccessRequest) => [
    r.note,
    fmtRelative(r.created_at),
    !r.verified && "Address not confirmed",
    r.approved_at && "Approved",
  ].filter(Boolean).join(" · ");

  return (
    <Show when={data()}>
      {(d) => (
        <div class="settings">
          <div class="group">
            <h2>Sign-ups</h2>
            <SwitchRow label="Open sign-ups" checked={d().open} onChange={(open) => void setOpen(open)}
              hint={d().open ? "Anyone can make an account." : "New people request access below. Workspace invitations still work."} />
          </div>
          <Show when={!d().open || requests().length}>
            <div class="group">
              <div class="group-head">
                <h2>Access requests</h2>
                <Show when={waiting()}><span class="hint">{waiting()} waiting</span></Show>
              </div>
              <For each={requests()} fallback={<div class="row empty">No requests</div>}>{(r) => (
                <div class="row">
                  <div><div>{r.email}</div><div class="hint">{hint(r)}</div></div>
                  <div class="row">
                    <Show when={!r.approved_at}><Button size="sm" variant="outline" aria-label={`Approve ${r.email}`} onClick={() => void approve(r, true)}>Approve</Button></Show>
                    <Button size="sm" variant="ghost" aria-label={`${r.approved_at ? "Remove" : "Dismiss"} ${r.email}`} onClick={() => dismiss(r)}>{r.approved_at ? "Remove" : "Dismiss"}</Button>
                  </div>
                </div>
              )}</For>
            </div>
          </Show>
        </div>
      )}
    </Show>
  );
}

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

function Signups(props: { stats: AdminStats; range: number }) {
  const days = () => rangeDays(props.stats.days, props.range);
  const peak = () => days().reduce((top, d) => (d.signups > top.signups ? d : top), days()[0]);
  const max = () => Math.max(1, peak().signups);
  const summary = () => peak().signups
    ? `Sign-ups per day over ${props.range} days, most on ${fmtDay(peak().day)}: ${count(peak().signups)}`
    : `No sign-ups in the last ${props.range} days`;
  return (
    <section class="stats-focus" aria-label="Sign-ups per day">
      <p class="stats-total"><strong>{count(props.stats.signups)}</strong> sign-up{props.stats.signups === 1 ? "" : "s"}</p>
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
          <span class="muted"> {count(props.group.reports)} report{props.group.reports === 1 ? "" : "s"} · {fmtRelative(props.group.last_seen)} · {props.group.versions.join(", ")}</span>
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
  // Keeps the range the data is for, so the chart doesn't pad the old range's
  // days to the new one while the new data loads.
  const [stats, { refetch }] = createResource(range, async (r) => ({ ...(await props.store.api.adminStats(Number(r))), range: Number(r) }));
  const [crashes] = createResource(() => props.store.api.adminCrashes());
  return (
    <>
      <header>
        <h1>Server stats</h1>
        <div class="actions">
          <Segmented label="Range" options={RANGES} value={range()} onChange={setRange} />
        </div>
      </header>
      <Show when={!stats.error} fallback={
        <Show when={!(stats.error instanceof ApiError && stats.error.status === 404)}
          fallback={<p class="muted">Server stats are only for the people who run this server.</p>}>
          <p class="muted">Server stats didn't load. <Button variant="link" onClick={refetch}>Try again</Button></p>
        </Show>
      }>
        <Show when={stats()} fallback={<p class="muted">Loading</p>}>
          {(s) => (
            <div class="server-stats">
              <SignUpRequests store={props.store} />
              <LaunchListGroup store={props.store} />
              <Signups stats={s()} range={s().range} />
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
                {count(s().sealed_workspaces)} workspace{s().sealed_workspaces === 1 ? "" : "s"} with encrypted notes ·
                crash reports on for {count(s().consent.granted)}, off for {count(s().consent.declined)}, not asked {count(s().consent.unasked)}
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
