// The run of a workflow that an entry of Today's tray started: how it stands,
// and its Stop.
import { createEffect, createMemo, onCleanup, untrack } from "solid-js";
import type { AskedWorkflow } from "./capture";
import { uuidOf } from "./capture";
import { notice } from "./notify";
import { runState } from "./run_result";
import type { Store } from "./store";
import { watchWorking, working } from "./working";

const SAID = { ask: "Not started", queued: "Waiting to start", starting: "Starting", started: "Started", stopped: "Stopped" };

// What became of it, in the words of the Runs list once the run has ended.
export const askedWords = (store: Store, { state, run }: AskedWorkflow) => (state === "started" && run && run.status !== "running" ? runState(store, run).text : SAID[state]);

// Whether the run can change by itself.
const moves = ({ state, run }: AskedWorkflow) => state === "started" && (!run || run.status === "running" || !!run.retrying || !!run.asks);

// As the Runs list has it: only that says whether it is tried again or asks.
const readRun = async (store: Store, { id, runId }: AskedWorkflow) => (await store.api.allWorkflowRuns({ workflow: id })).find((run) => run.id === runId);

// Keeps `run` of the workflow as the server has it, until it has ended. What
// tells Working now of a change tells this too.
export function followAsked(store: Store, asked: () => AskedWorkflow | undefined) {
  const runId = createMemo(() => { const now = asked(); return now && moves(now) ? now.runId : undefined; });
  createEffect(() => {
    const id = runId();
    if (!id) return;
    const { generation } = store;
    onCleanup(watchWorking(store));
    let sent = 0;
    createEffect(() => {
      const { items } = working(store);
      const now = untrack(asked);
      if (!now || (now.run?.status === "running" && items.some((item) => item.id === id))) return;
      const ask = ++sent;
      // Without an answer it is asked for with the next change.
      void readRun(store, now).then((run) => {
        if (!run || ask !== sent || store.stale(generation)) return;
        store.ai.track(run);
        store.captureChat.workflowNow(id, { run });
      }, () => {});
    });
    onCleanup(() => { sent++; });
  });
}

// Whether Stop can end it: the server has given this member its run, or holds
// the request for one.
export const mayStop = ({ state, run }: AskedWorkflow) => state === "queued" || (state === "started" && run?.status === "running");

// Stops the workflow that message `id` asked for. Throws when the server
// didn't take it.
export async function stopAsked(store: Store, id: string, asked: AskedWorkflow) {
  const { name, runId, state } = asked;
  const { api, captureChat: chat, generation } = store;
  const stopped = () => notice({ text: `Stopped ${name}` });
  if (state === "queued") {
    const entry = uuidOf({ id });
    await api.dismissAskedWorkflow(entry);
    // It may have started first, and an older server leaves it waiting.
    const { workflow } = await api.takeJournalEntry(entry);
    if (store.stale(generation)) return;
    if (workflow === "queued") throw new Error("That didn't work.");
    if (workflow !== "started") {
      chat.workflowNow(runId, { state: "stopped" });
      return stopped();
    }
  }
  let run = await api.cancelAiRun(runId);
  // A run that this device drives takes no further step.
  void import("./device_loop").then((m) => m.stopDeviceRun(runId));
  // One that ended first says so in its line.
  if (run.status !== "cancelled") run = (await readRun(store, asked).catch(() => undefined)) ?? run;
  if (store.stale(generation)) return;
  store.ai.track(run);
  chat.workflowNow(runId, { state: "started", run });
  if (run.status === "cancelled") stopped();
}
