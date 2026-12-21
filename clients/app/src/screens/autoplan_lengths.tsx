import { createSignal, Show } from "solid-js";
import type { Store } from "../store";
import type { AutoplanPlacement } from "../types";
import { fmtMinutes } from "../format";
import { Switch, SwitchControl, SwitchLabel, SwitchThumb } from "~/ui/switch";

// The lengths in the Autoplan and Replan sheets, loaded with them.

// A length Autoplan filled in from done tasks, with what it read: "2 h
// from 5 similar tasks". The default length goes unsaid.
export function givenLine(store: Store, p: AutoplanPlacement) {
  const from = p.given_from;
  if (p.given_minutes == null || !from || from.kind === "default") return null;
  const n = from.count ?? 0;
  const project = store.projects.get(store.tasks.get(p.id)?.project_id || "")?.name;
  const source = from.kind === "similar" ? `from ${n} similar ${n === 1 ? "task" : "tasks"}`
    : from.kind === "project" && project ? `from ${n} tasks in ${project}` : `from ${n} of your tasks`;
  return `${fmtMinutes(p.given_minutes)} ${source}`;
}

// "Use the time tasks really take", remembered for the member on this device.
export function realisticChoice(store: Store) {
  const key = `autoplan_realistic:${store.accountId}`;
  const [on, setOn] = createSignal(store.read(key) === "1");
  return { on, set: (next: boolean) => { setOn(next); store.write(key, next ? "1" : ""); } };
}

// The switch, shown only while it is on or would change a length.
export function RealisticSwitch(props: { checked: boolean; changes: number; busy: boolean; onChange: (on: boolean) => void }) {
  return (
    <Show when={props.checked || props.changes > 0}>
      <Switch class="realistic-switch" checked={props.checked} disabled={props.busy} onChange={props.onChange}>
        <SwitchControl size="sm"><SwitchThumb /></SwitchControl>
        <SwitchLabel>Use the time tasks really take</SwitchLabel>
      </Switch>
    </Show>
  );
}
