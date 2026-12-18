import { createResource, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import { Button } from "~/ui/button";
import { fmtRelative } from "../format";
import { attempt, notice } from "../notify";
import type { AdminStats, CrashGroup } from "../types";

const count = (n: number) => n.toLocaleString();
// Groups shown before Show more, and frames shown in an open report.
const FIRST = 3;
const FRAMES = 12;

type Frame = { function?: string; file?: string; line?: number; column?: number };
const frames = (sample: Record<string, unknown>): Frame[] =>
  Array.isArray(sample.frames) ? (sample.frames as Frame[]).slice(0, FRAMES) : [];
const place = (f: Frame) => [f.file, f.line, f.column].filter((x) => x != null).join(":");

// One group: the error and how often on the first line, where it was thrown
// and when last on the second. Opening it loads the newest report.
function Crash(props: { store: Store; group: CrashGroup }) {
  const [open, setOpen] = createSignal(false);
  const [sample] = createResource(() => open() && props.group.fingerprint, (f) => props.store.api.adminCrash(f));
  const g = () => props.group;
  const copy = async () => {
    const s = sample.error ? undefined : sample();
    if (s && await attempt(() => navigator.clipboard.writeText(JSON.stringify(s, null, 2)))) notice({ text: "Copied" });
  };
  return (
    <li>
      <details onToggle={(e) => setOpen(e.currentTarget.open)}>
        <summary>
          <span class="crash-line">
            <span class="crash-name">{g().error_name}</span>
            <span class="crash-count">{count(g().reports)} report{g().reports === 1 ? "" : "s"}</span>
          </span>
          <span class="crash-line crash-sub">
            <span class="crash-frame">{g().top_frame ? `${g().top_frame!.function} ${g().top_frame!.file}:${g().top_frame!.line}` : "No stack"}</span>
            <span>{fmtRelative(g().last_seen)}</span>
          </span>
        </summary>
        <Show when={!sample.error && sample()} fallback={<p class="muted crash-body">{sample.error ? "This report didn't load." : "Loading"}</p>}>
          {(s) => (
            <div class="crash-body">
              <Show when={typeof s().message === "string"}><p class="crash-message">{s().message as string}</p></Show>
              <ol class="crash-frames">
                <For each={frames(s())}>{(f) => <li><span>{f.function ?? "anonymous"}</span> <span class="crash-place">{place(f)}</span></li>}</For>
              </ol>
              <p class="muted">{[g().versions.join(", "), g().platforms.join(", ")].filter(Boolean).join(" on ")}</p>
              <Button variant="link" class="stats-more" onClick={() => void copy()}>Copy report</Button>
            </div>
          )}
        </Show>
      </details>
    </li>
  );
}

// Crash reports from the last 30 days grouped by fingerprint, newest first.
export function Crashes(props: { store: Store; consent: AdminStats["consent"] | undefined }) {
  const [crashes] = createResource(() => props.store.api.adminCrashes());
  const [all, setAll] = createSignal(false);
  // Reading a failed resource throws, which would take the page with it.
  const groups = () => (crashes.error ? [] : crashes()?.groups ?? []);
  return (
    <div class="group">
      <div class="group-head">
        <h2>Crashes</h2>
        <Show when={props.consent}>{(c) => <span class="hint">Reports on for {count(c().granted)}, off for {count(c().declined)}</span>}</Show>
      </div>
      <Show when={groups().length} fallback={<p class="muted">{crashes.error ? "Crash reports didn't load." : "No crash reports in the last 30 days."}</p>}>
        <p class="hint">Last 30 days</p>
        <ol class="stats-crashes">
          <For each={all() ? groups() : groups().slice(0, FIRST)}>{(g) => <Crash store={props.store} group={g} />}</For>
        </ol>
        <Show when={!all() && groups().length > FIRST}>
          <Button variant="link" class="stats-more" onClick={() => setAll(true)}>Show {groups().length - FIRST} more</Button>
        </Show>
      </Show>
    </div>
  );
}
