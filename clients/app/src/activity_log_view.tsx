// The activity log's views: its setting, Today's line and the apps used
// during a finished focus session. Desktop app only; each renders nothing
// while the log is off, empty or not supported on this desktop.
import { createResource, createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "./store";
import { Button } from "~/ui/button";
import { Row } from "./screens/settings/row";
import { confirm } from "./screens/confirm";
import { attempt } from "./notify";
import { fmtMinutes } from "./format";
import {
  ACTIVITY_CHANGED, activitySpans, activityStatus, byApp, clearActivity, setActivityMode, totalMinutes,
  type ActivityMode
} from "./activity_log";
import "./styles/activity_log.css";

// A counter bumped on every change to the log, so readers fetch again.
function useVersion() {
  const [version, setVersion] = createSignal(0);
  const bump = () => setVersion((v) => v + 1);
  window.addEventListener(ACTIVITY_CHANGED, bump);
  onCleanup(() => window.removeEventListener(ACTIVITY_CHANGED, bump));
  return version;
}

const MODES: [ActivityMode, string][] = [["off", "Off"], ["apps", "Apps"], ["titles", "Apps and window titles"]];

export function ActivitySetting(props: { store: Store }) {
  const version = useVersion();
  const [status, { mutate }] = createResource(version, () => activityStatus(props.store).catch(() => null));
  const set = async (mode: ActivityMode, select: HTMLSelectElement) => {
    const s = status();
    if (!s) return;
    if (s.mode === "titles" && mode !== "titles" && !s.empty && !(await confirm("Delete the window titles kept so far?", {
      body: "The time per app stays.", action: "Delete titles", danger: true
    }))) {
      select.value = s.mode;
      return;
    }
    if (!(await attempt(() => setActivityMode(props.store, mode)))) select.value = s.mode;
    else mutate({ ...s, mode, mine: true });
  };
  const clear = async () => {
    if (await confirm("Clear the activity log?", { body: "Deletes every app and window title kept on this computer.", action: "Clear", danger: true })) {
      await attempt(() => clearActivity(props.store));
    }
  };
  return (
    <Show when={status()}>{(s) => (
      <div class="group activity-setting">
        <h2>Activity log</h2>
        <Row label="Record the active window on this computer" for="activity-mode" hint={s().supported ? "Not synced or sent anywhere." : "Not available on this desktop."}>
          <select id="activity-mode" disabled={!s().supported && s().mode === "off"} onChange={(e) => void set(e.currentTarget.value as ActivityMode, e.currentTarget)}>
            <For each={MODES}>{([value, label]) => <option value={value} selected={value === s().mode}>{label}</option>}</For>
          </select>
        </Row>
        <Show when={!s().empty}>
          <div class="row">
            <Button size="sm" variant="danger-quiet" class="edge" onClick={() => void clear()}>Clear activity log</Button>
          </div>
        </Show>
      </div>
    )}</Show>
  );
}

// Reads the log for [from, to) again when either moves or the log changes.
function useSpans(store: Store, range: () => { from: number; to: number }) {
  const version = useVersion();
  const [spans] = createResource(
    () => ({ ...range(), v: version() }),
    ({ from, to }) => activitySpans(store, from, to).catch(() => [])
  );
  return () => spans.latest ?? [];
}

// Today's timeline: one folded line with the time on this computer so far,
// opening to the time per app.
export function TodayActivity(props: { store: Store; from: number; to: number; clock: (ms: number) => string }) {
  const spans = useSpans(props.store, () => ({ from: props.from, to: props.to }));
  const [open, setOpen] = createSignal(false);
  const apps = () => byApp(spans());
  return (
    <Show when={apps().length}>
      <li class="tl-row tl-activity"><time>{props.clock(spans()[0]!.start)}</time><i />
        <button type="button" class="tl-fold" aria-expanded={open()} onClick={() => setOpen(!open())}>On this computer · {fmtMinutes(totalMinutes(spans()))}</button>
        <Show when={open()}>
          <ul class="activity-apps">
            <For each={apps()}>{(a) => (
              <li>
                <span class="app">{a.app}</span><span class="minutes">{fmtMinutes(a.minutes)}</span>
                <Show when={a.titles.length}>
                  <ul><For each={a.titles}>{(t) => <li><span class="app">{t.title}</span><span class="minutes">{fmtMinutes(t.minutes)}</span></li>}</For></ul>
                </Show>
              </li>
            )}</For>
          </ul>
        </Show>
      </li>
    </Show>
  );
}

// A finished focus session's card: the apps used during it, most first.
export function SessionActivity(props: { store: Store; from: number; to: number }) {
  const spans = useSpans(props.store, () => ({ from: props.from, to: props.to }));
  const top = () => byApp(spans()).slice(0, 3).map((a) => `${a.app} ${fmtMinutes(a.minutes)}`).join(", ");
  return (
    <Show when={top()}>
      <div class="muted session-activity">{top()}</div>
    </Show>
  );
}
