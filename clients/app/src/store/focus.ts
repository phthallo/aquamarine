import type { FocusSession, FocusThen } from "../types";
import { addDays } from "../calendar";
import { instant } from "../zone";
import { focusMinutes } from "../today_timeline";
import { blockMinutes, taskBlock, localId } from "./shared";
import { StorePreferences } from "./preferences";
import { isClosed } from "../task_status";

export abstract class StoreFocus extends StorePreferences {
  // Focus sessions run on this device's clock and queue like other writes,
  // with their own times, so a session finished offline is kept as it ran.
  // One runs at a time: starting while one runs answers the running one.

  async startFocus(taskId: string | null = null, plannedMinutes?: number) {
    const running = this.runningFocus;
    if (running) return running;
    const task = taskId ? this.tasks.get(this.serverId(taskId)) : null;
    const now = Date.now();
    // From any entry point, focus on a task runs to the end of its span in
    // Today's Now row; outside it, to the end of its calendar block.
    const day = this.today?.date;
    const dayEnd = day ? instant(addDays(day, 1), 0, 0, this.pref("timezone") || undefined).getTime() : undefined;
    const block = task && taskBlock(task);
    const left = (task && focusMinutes(task, now, dayEnd, Number(this.pref("default_task_minutes")) || 30))
      || (block && block.start <= now && block.end > now ? Math.ceil((block.end - now) / 60000) : 0);
    const minutes = Math.min(240, Math.max(1, plannedMinutes || left || task?.duration_minutes || this.focusMinutes));
    const session: FocusSession = {
      id: localId(), task_id: task?.id || null, task_title: task?.title || null, task_scheduled_at: task?.scheduled_at || null,
      started_at: new Date(now).toISOString(), ended_at: null, planned_minutes: minutes, outcome: null, auto_extend: false
    };
    this.focusSessions.set(session.id, session);
    if (task?.paused_at) this.tasks.set(task.id, { ...task, paused_at: null });
    this.enqueue({ kind: "focus.start", id: session.id, task_id: session.task_id, planned_minutes: minutes, started_at: session.started_at });
    return session;
  }

  // The task's calendar block moves with the session once the block has
  // started, here and on the server.
  // `once`: an auto-extend, which another open device may send for the same
  // end, so the server applies only the first.
  async stretchFocus(id: string, deltaMinutes: number, once = false) {
    const before = this.focusSessions.get(id)?.planned_minutes ?? 0;
    const session = this.patchFocus(id, (s) => ({ planned_minutes: Math.min(240, Math.max(1, s.planned_minutes + deltaMinutes)) }));
    const applied = session.planned_minutes - before;
    const task = this.startedBlockTask(session);
    if (task && applied) this.tasks.set(task.id, { ...task, duration_minutes: Math.min(1440, Math.max(1, blockMinutes(task) + applied)) });
    this.enqueue({ kind: "focus.stretch", id, delta: deltaMinutes, planned: session.planned_minutes, ...(once ? { if_planned: before } : {}) });
    return session;
  }

  async autoExtendFocus(id: string, on: boolean) {
    const session = this.patchFocus(id, () => ({ auto_extend: on }));
    this.enqueue({ kind: "focus.auto_extend", id, on });
    return session;
  }

  // Finishing with `then` also completes or pauses the task; "done_now"
  // also ends its calendar block now. The server does the same when the
  // write reaches it.
  async finishFocus(id: string, outcome: "finished" | "stopped", then?: FocusThen) {
    const endedAt = new Date().toISOString();
    const session = this.patchFocus(id, (s) => (s.ended_at ? {} : { ended_at: endedAt, outcome }));
    if (then && session.task_id) {
      const task = this.tasks.get(session.task_id);
      const block = then === "done_now" ? this.startedBlockTask(session) : null;
      if (block && Date.parse(endedAt) > Date.parse(block.scheduled_at!)) {
        this.tasks.set(block.id, { ...block, duration_minutes: Math.min(1440, Math.max(1, Math.ceil((Date.parse(endedAt) - Date.parse(block.scheduled_at!)) / 60000))) });
      }
      const latest = task && this.tasks.get(task.id)!;
      if (latest) this.tasks.set(latest.id, then === "pause" ? { ...latest, paused_at: endedAt } : { ...latest, status: "done", completed_at: endedAt });
    }
    this.enqueue({ kind: "focus.finish", id, outcome, then, ended_at: endedAt });
    return session;
  }

  // The session's task when its block has started and had not ended when
  // the session began.
  protected startedBlockTask(session: FocusSession) {
    const task = session.task_id ? this.tasks.get(session.task_id) : null;
    const block = task && !isClosed(task) ? taskBlock(task) : null;
    if (!block || block.start > Date.now() || block.end < Date.parse(session.started_at)) return null;
    return task;
  }

  protected patchFocus(id: string, patch: (s: FocusSession) => Partial<FocusSession>): FocusSession {
    const known = this.focusSessions.get(id);
    if (!known) throw new Error("That focus session is not on this device");
    const session = { ...known, ...patch(known) };
    this.focusSessions.set(id, session);
    return session;
  }

  // A session older than the recent list the refresh fetched.
  async loadFocusSession(id: string) {
    const session = await this.api.focusSession(id);
    this.focusSessions.set(session.id, session);
    this.snapshot();
    this.changed();
    return session;
  }
}
