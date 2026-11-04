import { h, replace, attempt, confirm, dialog } from "../dom.js";
import { fmtClock, fmtSecondsShort, fmtTime } from "../format.js";

export function routinesScreen(store, nav) {
  const el = h("div.page");
  function draw() {
    const list = store.routineList.filter((r) => !r.archived_at);
    replace(el,
      h("header", h("h1", "Routines")),
      list.length
        ? list.map((r) => h("div.routine-row", [
          h("span.icon", r.icon || "◷"),
          h("div.body", [
            h("div.name", r.name),
            h("div.meta", [`${(r.steps || []).length} steps`, r.predicted_seconds ? ` · ${fmtSecondsShort(r.predicted_seconds)}` : "", r.finish_by ? ` · by ${r.finish_by}` : ""].join(""))
          ]),
          h("button.btn.small", { onclick: () => nav.routine(r.id) }, "Start")
        ]))
        : h("div.empty", "No routines yet. Add one in the web settings.")
    );
  }
  draw();
  return { el, update: draw };
}

// A routine run: one step at a time with a countdown against the step's
// predicted time, and the whole run against the finish-by time.
export function routineRunScreen(store, nav, routineId) {
  const el = h("div.page");
  const routine = store.routines.get(routineId);
  let run = null;
  let tick = null;
  let busy = false;
  let disposed = false;

  if (!routine) {
    replace(el, h("div.empty", "This routine is gone."));
    return { el };
  }

  // Resumes the run in progress, or asks for a finish-by time and starts one.
  async function start() {
    let running = null;
    await attempt(async () => {
      const { running_run_id: runId } = await store.api.routine(routineId);
      if (runId) running = await store.api.run(routineId, runId);
    });
    if (disposed) return;
    if (running) {
      run = running;
    } else {
      const finishBy = await askFinishBy(routine, store.timeFormat);
      if (disposed) return;
      if (finishBy === null) return nav.go("routines");
      const ok = await attempt(async () => { run = await store.api.startRun(routineId, finishBy); });
      if (disposed) return;
      if (!ok) return nav.go("routines");
    }
    tick = setInterval(tickClock, 1000);
    draw();
  }

  async function act(call) {
    if (busy) return;
    busy = true;
    await attempt(async () => { run = await call(); });
    busy = false;
    if (!disposed) draw();
  }

  // Each second only the clock, pace line and bar change, so the buttons
  // keep their nodes and a click is never lost between two redraws.
  function tickClock() {
    if (!run || run.status !== "running") return;
    const t = timing();
    const clock = el.querySelector(".clock");
    if (!clock) return draw();
    clock.textContent = t.clockText;
    clock.classList.toggle("over", t.over);
    const pace = el.querySelector(".pace");
    pace.textContent = t.paceText;
    pace.classList.toggle("behind", t.behind);
    const fill = el.querySelector(".bar-fill");
    fill.style.width = `${t.fill}%`;
    fill.classList.toggle("over", t.over);
  }

  function timing() {
    const current = run.steps.find((s) => s.id === run.current_step_run_id);
    const now = Date.now();
    const started = current?.started_at ? new Date(current.started_at).getTime() : now;
    const elapsed = Math.max(0, Math.round((now - started) / 1000));
    const predicted = current?.predicted_seconds || 0;
    const left = predicted - elapsed;
    const over = predicted > 0 && left < 0;
    const fill = predicted > 0 ? Math.min(100, (elapsed / predicted) * 100) : 0;
    const target = run.target_finish_at ? new Date(run.target_finish_at) : null;
    const remaining = run.steps.filter((s) => !s.outcome && s.id !== run.current_step_run_id).reduce((s, x) => s + (x.predicted_seconds || 0), 0);
    const eta = new Date(now + (Math.max(0, left) + remaining) * 1000);
    const behind = !!target && eta > target;
    const paceText = target
      ? (behind
        ? `Finishing ${fmtClock(Math.round((eta - target) / 1000))} late, after ${fmtTime(target.toISOString(), store.timeFormat)}`
        : `On track for ${fmtTime(target.toISOString(), store.timeFormat)}`)
      : `About ${fmtSecondsShort(Math.max(0, left) + remaining)} left`;
    return { current, over, fill, behind, paceText, clockText: predicted > 0 ? fmtClock(left) : fmtClock(elapsed) };
  }

  function draw() {
    if (!run) {
      replace(el, h("div.focus", [h("div.step-icon", routine.icon || "◷"), h("div.step-name", routine.name)]));
      return;
    }
    if (run.status !== "running") {
      clearInterval(tick);
      const total = run.steps.reduce((s, x) => s + (x.elapsed_seconds || 0), 0);
      replace(el, h("div.focus", [
        h("div.step-icon", run.status === "finished" ? "✓" : "–"),
        h("div.finished", run.status === "finished" ? "Done" : "Stopped"),
        h("div.pace", `${fmtClock(total)} in total`),
        h("div.controls", h("button.btn-primary", { onclick: () => nav.go("routines") }, "Back to routines"))
      ]));
      return;
    }
    const { current, over, fill, behind, paceText, clockText } = timing();

    replace(el, h("div.focus", [
      h("div.step-icon", current?.icon || routine.icon || "◷"),
      h("div.step-name", current?.name || routine.name),
      h("div.clock", { class: over ? "over" : "" }, clockText),
      h("div.pace", { class: behind ? "behind" : "" }, paceText),
      h("div.bar-track", h("div.bar-fill", { class: over ? "over" : "", style: { width: `${fill}%` } })),
      h("div.controls", [
        h("button.btn-primary.big", { onclick: () => act(() => store.api.advanceRun(routineId, run.id, "done")), disabled: busy }, "Done"),
        h("button.btn", { onclick: () => act(() => store.api.advanceRun(routineId, run.id, "skipped")), disabled: busy }, "Skip"),
        h("button.btn", { onclick: () => act(() => store.api.deferRun(routineId, run.id)), disabled: busy, title: "Move this step to the end" }, "Later"),
        h("button.btn-quiet", { onclick: stop, disabled: busy }, "Stop")
      ]),
      h("div.steps", run.steps.map((s) => h("div.step", {
        class: s.id === run.current_step_run_id ? "current" : s.outcome ? "done" : ""
      }, [
        h("span", s.icon || "·"),
        h("span.n", s.name),
        h("span.dur", s.outcome ? fmtClock(s.elapsed_seconds || 0) : fmtSecondsShort(s.predicted_seconds || 0))
      ])))
    ]));
  }

  async function stop() {
    if (!(await confirm("Stop this routine?", { action: "Stop", danger: true }))) return;
    await act(() => store.api.abandonRun(routineId, run.id));
  }

  draw();
  start();
  return {
    el,
    dispose: () => {
      disposed = true;
      clearInterval(tick);
    }
  };
}

// Asks when the routine should be finished. Resolves with an ISO time,
// undefined for no target, or null when dismissed.
function askFinishBy(routine, timeFormat) {
  return dialog((close) => {
    const now = new Date();
    const fallback = routine.finish_by || "";
    const input = h("input", { type: "time", value: fallback, autofocus: true });
    const go = () => {
      if (!input.value) return close(undefined);
      const [hh, mm] = input.value.split(":").map(Number);
      const at = new Date(now);
      at.setHours(hh, mm, 0, 0);
      if (at < now) at.setDate(at.getDate() + 1);
      close(at.toISOString());
    };
    input.addEventListener("keydown", (e) => { if (e.key === "Enter") go(); });
    return h("div.stack", [
      h("h2", routine.name),
      h("p.muted", `${(routine.steps || []).length} steps, about ${fmtSecondsShort(routine.predicted_seconds || 0)}. Now ${fmtTime(now.toISOString(), timeFormat)}.`),
      h("div.field", [h("label", "Finish by"), input]),
      h("div.row", [h("button.btn-primary", { onclick: go }, "Start"), h("button.btn-quiet", { onclick: () => close(null) }, "Cancel")])
    ]);
  });
}
