import { createSignal, For, Show } from "solid-js";
import { render } from "solid-js/web";
import type { Store } from "../store";
import type { Autoplan, AutoplanPlacement, AutoplanUnplaced } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { fmtMinutes, fmtTime } from "../format";
import { attempt, note } from "../notify";

const REASONS: Record<string, string> = {
  too_long: "longer than work hours",
  no_room: "no free gap that long"
};

export const addLabel = (n: number) => (n ? `Add ${n} ${n === 1 ? "block" : "blocks"}` : "Add blocks");

export function placementEnd(p: AutoplanPlacement) {
  return new Date(new Date(p.scheduled_at).getTime() + p.duration_minutes * 60000).toISOString();
}

// Asks the server what Autoplan would place in the days from `from` to
// `to`. Resolves null, after a note, when it failed or there is nothing to
// show.
export async function previewPlan(store: Store, from?: string, to?: string): Promise<Autoplan | null> {
  let plan: Autoplan;
  try {
    plan = await store.autoplanPreview(from, to);
  } catch (e) {
    note((e as Error)?.message || "That didn't work. Try again.", "error");
    return null;
  }
  if (!plan.placements.length && !plan.unplaced.length) {
    note("Nothing left to plan.");
    return null;
  }
  return plan;
}

// Saves the placements of `ids` from a preview of `from`..`to`. Resolves
// true when the request went through.
export function applyPlan(store: Store, from: string, to: string, ids: string[]) {
  return attempt(async () => {
    const planned = await store.autoplan(from, to, ids);
    const tasks = (n: number) => `${n} ${n === 1 ? "task" : "tasks"}`;
    if (planned < ids.length) note(`Planned ${planned} of ${tasks(ids.length)}. The free time changed since the preview.`, "warning");
    else note(planned ? `Planned ${tasks(planned)}` : "Nothing left to plan.");
  });
}

// The tasks a plan could not place, each with why.
export function LeftForLater(props: { unplaced: AutoplanUnplaced[] }) {
  const SHORT = 3;
  const [all, setAll] = createSignal(false);
  const shown = () => (all() ? props.unplaced : props.unplaced.slice(0, SHORT));
  return (
    <Show when={props.unplaced.length}>
      <section class="left-for-later" aria-label="Left for later">
        <h3>Left for later</h3>
        <ul>
          <For each={shown()}>{(u) => (
            <li><span class="n">{u.title || "Untitled"}</span> <span class="why">{fmtMinutes(u.duration_minutes)}, {REASONS[u.reason] || u.reason}</span></li>
          )}</For>
        </ul>
        <Show when={props.unplaced.length > SHORT}>
          <button type="button" class="link" aria-expanded={all()} onClick={() => setAll(!all())}>
            {all() ? "Show fewer" : `${props.unplaced.length - SHORT} more`}
          </button>
        </Show>
      </section>
    </Show>
  );
}

// Autoplan from a screen without a calendar grid: previews the plan for
// `from`..`to` (today when unset) as a list where each block can be
// dropped, then saves the ones kept.
export async function autoplanSheet(store: Store, from?: string, to?: string) {
  const plan = await previewPlan(store, from, to);
  if (!plan) return;
  await new Promise<void>((resolve) => {
    const dispose = render(() => {
      const [dropped, setDropped] = createSignal<ReadonlySet<string>>(new Set());
      const [busy, setBusy] = createSignal(false);
      const kept = () => plan.placements.filter((p) => !dropped().has(p.id));
      const toggle = (id: string) => {
        const next = new Set(dropped());
        if (!next.delete(id)) next.add(id);
        setDropped(next);
      };
      const close = () => { queueMicrotask(dispose); resolve(); };
      const add = async () => {
        setBusy(true);
        const ok = await applyPlan(store, plan.from, plan.to, kept().map((p) => p.id));
        setBusy(false);
        if (ok) close();
      };
      const time = (p: AutoplanPlacement) => `${fmtTime(p.scheduled_at, store.timeFormat)} – ${fmtTime(placementEnd(p), store.timeFormat)}`;
      return (
        <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
          <DialogContent class="autoplan-sheet">
            <DialogTitle>Autoplan</DialogTitle>
            <Show when={plan.placements.length} fallback={<p class="muted">No task fits the free time.</p>}>
              <ul class="plan-list">
                <For each={plan.placements}>{(p) => (
                  <li>
                    <label classList={{ dropped: dropped().has(p.id) }}>
                      <input type="checkbox" checked={!dropped().has(p.id)} onChange={() => toggle(p.id)} />
                      <span class="t">{time(p)}</span>
                      <span class="n">{p.title || "Untitled"}</span>
                    </label>
                  </li>
                )}</For>
              </ul>
            </Show>
            <LeftForLater unplaced={plan.unplaced} />
            <div class="form-actions">
              <Show when={plan.placements.length}>
                <Button disabled={busy() || !kept().length} onClick={add}>{addLabel(kept().length)}</Button>
              </Show>
              <Button variant="outline" onClick={close}>{plan.placements.length ? "Cancel" : "Close"}</Button>
            </div>
          </DialogContent>
        </Dialog>
      );
    }, document.createElement("div"));
  });
}
