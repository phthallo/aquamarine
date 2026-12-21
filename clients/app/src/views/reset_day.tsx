import { createSignal, Show, type JSX } from "solid-js";
import type { Store } from "../store";
import type { AiAction, Autoplan, AutoplanPlacement, AutoplanUnplaced } from "../types";
import type { Verb } from "../ai_session";
import { ChangeSet } from "~/ui/change-set";
import { Button } from "~/ui/button";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { fmtDay, fmtTime, fmtWeekday } from "../format";
import { attempt, notice, undoNote } from "../notify";
import { dayOf, validTimezone } from "../zone";
import { addDays } from "./task_views";
import { slippedTasks } from "./slipped";
import { LeftForLater, applyPlan, placementEnd } from "../screens/autoplan";
import { taskSheet } from "../screens/tasks";
import { givenLine, realisticChoice, RealisticSwitch } from "../screens/autoplan_lengths";
import "../styles/reset_day.css";

// "Replan": every slipped task gets a new time in the next seven days from
// Autoplan (the server's planner, core `schedule`). Its due date never
// changes; a task already past due may land on any of the seven days, a
// task due later no later than its due day. The times come as one set:
// accept all, the ticked ones or none, and undo them together. Tasks that
// fit nowhere are left as they are, under "left for later".

// Today and the six days after it.
const DAYS = 7;

// A placement as a row of the set, in the shape the AI's changes have.
function row(p: AutoplanPlacement, summary: string): AiAction {
  return {
    id: p.id, tool: "tasks_schedule", summary, arguments: { scheduled_at: p.scheduled_at, duration_minutes: p.duration_minutes },
    status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: new Date().toISOString()
  };
}

const plural = (n: number, noun: string) => `${n} ${n === 1 ? noun : `${noun}s`}`;

export async function resetDaySheet(store: Store) {
  const tz = validTimezone(store.pref("timezone"));
  const now = Date.now();
  const today = store.today?.date ?? dayOf(new Date(now), tz);
  const last = addDays(today, DAYS - 1);
  const overdue = slippedTasks(store, now);
  if (!overdue.length) { notice({ text: "Nothing is overdue." }); return; }
  const realistic = realisticChoice(store);
  const ids = overdue.map((t) => t.id);
  // The preview, its placements in time order.
  const ask = async (on: boolean): Promise<Autoplan | null> => {
    try {
      const plan = await store.autoplanPreview(today, last, ids, { replan: true, realistic: on });
      return { ...plan, placements: [...plan.placements].sort((a, b) => Date.parse(a.scheduled_at) - Date.parse(b.scheduled_at)) };
    } catch (e) {
      notice({ kind: "failed", text: (e as Error)?.message || "Couldn't plan the day. Try again." });
      return null;
    }
  };
  const first = await ask(realistic.on());
  if (!first) return;
  const day = (p: AutoplanPlacement) => fmtWeekday(new Date(`${dayOf(new Date(p.scheduled_at), tz)}T12:00`));
  const time = (p: AutoplanPlacement) => `${day(p)} ${fmtTime(p.scheduled_at, store.timeFormat, tz)} – ${fmtTime(placementEnd(p), store.timeFormat, tz)}`;
  const due = (p: AutoplanPlacement) => {
    const on = store.tasks.get(p.id)?.due_on;
    return [givenLine(store, p), on ? `due ${fmtDay(on, today)}` : null].filter(Boolean).join(" · ") || null;
  };

  await openDialog((close) => {
    const [busy, setBusy] = createSignal(false);
    const [plan, setPlan] = createSignal(first);
    const [left, setLeft] = createSignal(first.unplaced);
    // Flipping the switch asks for the preview again with the other lengths.
    const flip = async (on: boolean) => {
      realistic.set(on);
      setBusy(true);
      const next = await ask(on);
      setBusy(false);
      if (next) { setPlan(next); setLeft(next.unplaced); }
    };
    const decide = async (picked: AiAction[], verb: Verb) => {
      if (verb !== "apply") { close(); return; }
      setBusy(true);
      const byId = new Map(plan().placements.map((p) => [p.id, p]));
      const ok = await applyPlan(store, today, last, picked.map((a) => byId.get(a.id)!), { replan: true, realistic: realistic.on() });
      setBusy(false);
      if (ok) close();
    };
    const someday = async (u: AutoplanUnplaced) => {
      if (!await attempt(() => store.pauseTask(u.id))) return;
      setLeft((list) => list.filter((x) => x.id !== u.id));
      undoNote("Moved to Someday", () => store.resumeTask(u.id), () => store.pauseTask(u.id));
    };
    const open = (u: AutoplanUnplaced) => { close(); taskSheet(store, u.id); };
    const actions = (u: AutoplanUnplaced): JSX.Element => (
      <>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => open(u)}>Open</Button>
        <Button variant="link" size="sm" class="h-auto p-0" onClick={() => void someday(u)}>Someday</Button>
      </>
    );
    // The set of changes, drawn again for each preview.
    const changes = (current: Autoplan) => {
      const byId = new Map(current.placements.map((p) => [p.id, p]));
      const rows = current.placements.map((p) => row(p, `Plan “${p.title || "Untitled"}” at ${time(p)}`));
      const item = (action: AiAction, tick: JSX.Element | null) => {
        const p = byId.get(action.id)!;
        return (
          <li>
            <label class="plan-row">
              {tick}
              <span class="t">{time(p)}</span>
              <span class="n-due">
                <span class="n">{p.title || "Untitled"}</span>
                <span class="due">{due(p)}</span>
              </span>
            </label>
          </li>
        );
      };
      const n = current.placements.length;
      return n
        ? <ChangeSet label={`Move ${plural(n, "overdue task")}`} actions={rows} item={item} decide={decide} busy={busy()} inDialog />
        : <p class="muted">No task fits the free time.</p>;
    };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(); }}>
        <DialogContent class="autoplan-sheet reset-day">
          <DialogTitle>Replan</DialogTitle>
          <RealisticSwitch checked={realistic.on()} changes={plan().realistic ?? 0} busy={busy()} onChange={(on) => void flip(on)} />
          <Show when={plan()} keyed>{changes}</Show>
          <LeftForLater unplaced={left()} actions={actions} />
        </DialogContent>
      </Dialog>
    );
  });
}
