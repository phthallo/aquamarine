import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import { mountScreen } from "../solid";
import { Segmented } from "~/ui/segmented";
import { Button } from "~/ui/button";
import { fmtRelative } from "../format";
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
                    <Show when={!r.approved_at}><Button size="sm" variant="outline" onClick={() => void approve(r, true)}>Approve</Button></Show>
                    <Button size="sm" variant="ghost" onClick={() => dismiss(r)}>{r.approved_at ? "Remove" : "Dismiss"}</Button>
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
              <SignUpRequests store={props.store} />
              <LaunchListGroup store={props.store} />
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
