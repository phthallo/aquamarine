import { createResource, createSignal, For, Show } from "solid-js";
import type { Store } from "../store";
import { fmtRelative } from "../format";
import type { CrashGroup } from "../types";

const count = (n: number) => n.toLocaleString();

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

// Crash reports grouped by fingerprint, newest first.
export function Crashes(props: { store: Store }) {
  const [crashes] = createResource(() => props.store.api.adminCrashes());
  return (
    <div class="group">
      <h2>Crashes</h2>
      <Show when={crashes()?.groups.length} fallback={<p class="muted">No crash reports in the last 30 days.</p>}>
        <ol class="failure-log stats-crashes">
          <For each={crashes()!.groups}>{(g) => <Crash store={props.store} group={g} />}</For>
        </ol>
      </Show>
    </div>
  );
}
