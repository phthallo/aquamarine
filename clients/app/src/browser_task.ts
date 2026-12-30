// A task the AI does in the member's own browser: starting the one an answer
// suggests, following its run, and reading its results.
import { createEffect, createSignal, on, onCleanup, type Accessor } from "solid-js";
import { ApiError } from "./api";
import { refreshNeeds } from "./needs";
import type { Store } from "./store";
import { notesSealed } from "./suggest_setting";
import type { AiAction, AiBlock, AiRun, BrowserTask } from "./types";

export type SuggestedBlock = Extract<AiBlock, { type: "browser_task" }>;

// Which task each suggestion started, by its answer's run and place there;
// "" for one that was cancelled. On this device only.
const KEY = "aquamarine.browser-suggestions";
const KEPT = 50;
function load(): Record<string, string> {
  try { return JSON.parse(localStorage.getItem(KEY) || "{}"); } catch { return {}; }
}
const [started, setStarted] = createSignal(load());

export const startedFrom = (key: string): string | undefined => started()[key];

export const suggestionOf = (run: string): string | undefined => Object.keys(started()).find((key) => started()[key] === run);

export function remember(key: string, run: string) {
  const all = Object.fromEntries([...Object.entries(started()).filter(([k]) => k !== key), [key, run]].slice(-KEPT));
  setStarted(all);
  try { localStorage.setItem(KEY, JSON.stringify(all)); } catch { /* storage unavailable */ }
}

// The start links' fragments of the tasks that this window runs, by run:
// the key that their Task tab needs, which the server never gets.
const [fragments, setFragments] = createSignal<Record<string, string>>({});

// The address that opens a task's tab, or null where only the window that
// runs the task has it.
export const startLink = (run: string, task: BrowserTask): string | null =>
  task.start_path && !(task.runs_in_app && !fragments()[run]) ? task.start_path + (fragments()[run] ?? "") : null;

export async function startTask(store: Store, key: string, block: SuggestedBlock, canvasId?: string) {
  const attrs = { prompt: block.prompt, sites: block.sites, ...(canvasId && { canvas_id: canvasId }) };
  let run: AiRun;
  if (await notesSealed(store)) {
    const started = await (await import("./browser_drive")).startSealedTask(store, attrs);
    run = started.run;
    setFragments((all) => ({ ...all, [run.id]: started.fragment }));
  } else {
    run = await store.api.startBrowserTask(attrs);
  }
  remember(key, run.id);
}

const ASK_MS = 5_000;
// With the stream open, only what comes without a notice is left to ask
// for: a browser tab that lost its connection.
const ASK_LIVE_MS = 30_000;

export interface Followed {
  run: Accessor<AiRun | null>;
  // The server no longer has the run.
  gone: Accessor<boolean>;
  // The first request failed, or the last two did, so `run` may be out of
  // date.
  unreachable: Accessor<boolean>;
  // Takes an answer to a write, which is newer than a request under way.
  take: (run: AiRun) => void;
}

const waitingOf = (run: AiRun | null) => run?.browser?.waiting.length ?? 0;

// A task's run, kept fresh while the caller shows it and until it ends.
export function followTask(store: Store, id: Accessor<string>): Followed {
  const [run, setRun] = createSignal<AiRun | null>(null);
  const [gone, setGone] = createSignal(false);
  const [unreachable, setUnreachable] = createSignal(false);
  let taken = 0;
  let failures = 0;
  const take = (next: AiRun) => {
    taken++;
    failures = 0;
    setUnreachable(false);
    const before = waitingOf(run());
    setRun(next);
    if (waitingOf(next) !== before) void refreshNeeds(store);
    if (next.status !== "running") store.ai.track(next);
  };
  createEffect(on(id, (id) => {
    const generation = store.generation;
    setRun(null);
    setGone(false);
    setUnreachable(false);
    failures = 0;
    let following = true;
    let asking = false;
    let again = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const ask = async () => {
      clearTimeout(timer);
      again = true;
      if (asking || document.visibilityState !== "visible") return;
      asking = true;
      while (again && following) {
        again = false;
        const before = taken;
        try {
          const next = await store.api.aiRunStatus(id);
          if (!following) break;
          if (store.stale(generation)) following = false;
          else if (taken !== before) again = true;
          else {
            take(next);
            following = next.status === "running";
          }
        } catch (e) {
          if (following && e instanceof ApiError && e.status === 404) {
            following = false;
            setGone(true);
          } else if (following && taken === before) {
            failures++;
            if (failures > 1 || !run()) setUnreachable(true);
          }
        }
      }
      asking = false;
      if (following) timer = setTimeout(ask, store.live.up && !failures ? ASK_LIVE_MS : ASK_MS);
    };
    const told = (changed: string | null) => { if (following && (!changed || changed === id)) void ask(); };
    const shown = () => told(null);
    store.runWatch.add(told);
    document.addEventListener("visibilitychange", shown);
    void ask();
    onCleanup(() => {
      following = false;
      clearTimeout(timer);
      store.runWatch.delete(told);
      document.removeEventListener("visibilitychange", shown);
    });
  }));
  return { run, gone, unreachable, take };
}

// "Pay on shop.example", in the words the browser's tab asks with.
const ASKS: Record<string, string> = {
  send: "Send on",
  commit: "Add or accept on",
  sign_in: "Sign in to",
  delete: "Delete on",
  pay: "Pay on",
  share: "Give access on"
};
export function askText(ask: BrowserTask["waiting"][number]): string {
  if (ask.kind === "question") return ask.label || "A question";
  // Only a press asks with this kind, never a field.
  if (ask.kind === "commit" && ask.label) return `Press “${ask.label}” on ${ask.site || "a site"}`;
  const what = `${ASKS[ask.kind] ?? "Click on"} ${ask.site || "a site"}`;
  return [ask.label ? `${what}: “${ask.label}”` : what, ask.total].filter(Boolean).join(", ");
}

export function sitesDone(task: BrowserTask) {
  const ticked = task.sites.filter((s) => s.ticked);
  return `${ticked.filter((s) => s.state === "done").length} of ${ticked.length} site${ticked.length === 1 ? "" : "s"}`;
}

// Where the task is, and what the member can do about it.
export function stateLine(task: BrowserTask): string {
  switch (task.state) {
    case "planning": return "Finding sites";
    case "ready": return "Ready to open";
    case "paused":
      return task.paused_by === "start" ? "Start it in the Task tab" : task.connected ? "Paused. Resume in the Task tab" : "Paused. The Task tab isn't connected";
    case "running": return task.waiting.length ? "Waiting for you in the Task tab" : "Running in your browser";
    // No reason yet: it ran out of time and its results are being saved.
    case "ended": return !task.ended_reason ? "Ending" : task.ended_reason === "stopped" ? "Stopped" : task.ended_reason === "failed" ? "Failed" : "Done";
  }
}

// The change a task's end proposes: its results, as cards on a canvas.
export const resultsOf = (run: AiRun): AiAction | undefined => run.actions.find((a) => a.tool === "notes_add_results");

export interface ResultCard { name: string; total: string; parts: string[]; link: { text: string; url: string } | null }

const unescape = (text: string) => text.replace(/\\([\\`*_[\]<>#|~$@&])/g, "$1");

// One result card's Markdown (aquamarine-core's browser_task/results.rs) as its facts,
// without the words they were read from.
export function resultCard(markdown: string): ResultCard {
  const card: ResultCard = { name: "", total: "", parts: [], link: null };
  for (const line of markdown.split("\n")) {
    const total = /^Total(?:, added up)?: \*\*(.+?)\*\*/.exec(line);
    const link = /^\[(.*)\]\(<(https?:\/\/[^>]+)>\)/.exec(line);
    if (!card.name) card.name = unescape(line.replace(/^\*\*(.*)\*\*$/, "$1")).trim();
    else if (total) card.total = unescape(total[1]);
    else if (line.startsWith("- ")) card.parts.push(unescape(line.slice(2).replace(/ \(".*$/, "")));
    else if (link) card.link = { text: unescape(link[1]), url: link[2] };
  }
  return card;
}

export const resultCards = (action: AiAction): ResultCard[] =>
  (Array.isArray(action.arguments?.cards) ? action.arguments.cards : []).filter((c): c is string => typeof c === "string").map(resultCard);
