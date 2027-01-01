// The parts of an extension's page that the app draws and answers
// (`ui.part`): open tasks with the app's tick, on a goal the next step the
// Goal keeper suggests and its switch, and on the page of a person, an
// organisation or a place the facts from notes, under a line about the records
// that were merged into it. The app sends each part to the
// frame as a tree of elements and hears back which button was pressed, so
// the extension's code never sees a suggestion and can't press one.
import type { Store } from "../store";
import type { AiAction, GoalKeeper, Task } from "../types";
import type { Nav } from "../screens/shell";
import { ensurePack } from "../agent_packs";
import { fmtDayLabel, fmtTime, localDay } from "../format";
import { attempt, finishTask } from "../notify";
import { isClosed } from "../task_status";
import { dayOf } from "../zone";
import { factList, type PressedAt } from "../facts_list";
import { MERGED, mergedLine } from "../merged_line";
import { hostFor } from "./hosts";
import { decideWithUndo } from "~/ui/proposal-row";

const SLUG = "goal-keeper";
const GOALS = "goals";
// The extensions whose pages have facts.
const FACTS = ["people", "entities"];

// `press`: the button's name, sent back when it is pressed. `menu`: it opens one.
export interface Node { menu?: boolean; tag: string; cls?: string; text?: string; svg?: string; attrs?: Record<string, string>; press?: string; kids?: Node[] }
interface Spec { kind: string; value: unknown }

const CHECK = `<svg class="lucide" xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 6 9 17l-5-5"/></svg>`;
const OFFER = "Suggests next steps once a day, with your AI model";
const OUTCOMES = { applied: "Added", rejected: "Dismissed", answered: "Your answer" };

const el = (tag: string, cls: string, content?: string | (Node | null | false | undefined)[], more: Partial<Node> = {}): Node => ({
  tag, cls, ...(typeof content === "string" ? { text: content } : content ? { kids: content.filter((k): k is Node => !!k) } : {}), ...more
});

export function partsOf(html: string): (Spec | null)[] {
  const root = document.createElement("template");
  root.innerHTML = html;
  return [...root.content.querySelectorAll<HTMLElement>("[data-app-part]")].map((slot) => {
    try { return JSON.parse(slot.dataset.appPart || "") as Spec | null; } catch { return null; }
  });
}

const idOf = (v: unknown) => (typeof v === "string" && /^[\w-]{1,64}$/.test(v) ? v : null);

export function appParts(store: Store, nav: Nav, extensionId: string, post: (m: unknown) => void, redraw: () => void, drawn: (step: string | undefined) => void = () => {}) {
  let specs: (Spec | null)[] = [];
  let path = "";
  let sent = "";
  let focus: string[] = [];
  let tasksSeen = "";
  let gone = false;
  // The goal on the page, its keeper as the server last said, and for which
  // reading of the server's list of changes that was asked.
  let goal: string | null = null;
  let keeper: GoalKeeper | null = null;
  let failed = false;
  let askedFor = "";
  let busy = false;
  // The list of the record on the page, and that record's id.
  let facts: ReturnType<typeof factList> | null = null;
  let factsOf: string | null = null;
  // The records that were merged into it.
  let merged: ReturnType<typeof mergedLine> | null = null;
  let wasOffline = store.offline;
  // A press in the page is being carried out: the frame is told once, so that
  // the keyboard goes where the press leaves it.
  let pressing = 0;
  // The last choice made here, with what its Undo takes back.
  let said: { text: string; action?: AiAction; verb?: "undo" | "reopen" } | null = null;

  const format = () => store.pref("date_format") || "day_month";
  const today = () => store.today?.date || dayOf(new Date(), store.timezone);
  const day = (ymd: string) => fmtDayLabel(localDay(ymd), today(), format());
  const mayRead = (id: string) => hostFor(store)?.marksKind(extensionId, id, "task") === "task";
  const openTask = (id: string) => { const t = store.tasks.get(id); return t && !isClosed(t) ? t : null; };

  // Oldest first, as the run made them. One whose task was finished or given
  // a day meanwhile can't be added any more.
  const steps = () => (keeper?.on
    ? store.ai.proposals.filter((a) => a.goal?.id === goal && (a.tool !== "tasks_update" || openTask(String(a.arguments.id))?.due_on == null))
      .sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))
    : []);
  const titleOf = (a: AiAction) => (a.tool === "tasks_update"
    ? `${store.tasks.get(String(a.arguments.id))?.title ?? "Task"} by ${day(String(a.arguments.due_on))}`
    : String(a.arguments.title ?? a.summary));

  function stepPart(): Node[] | null {
    const [step, ...more] = steps();
    if (!step && !said) return null;
    // Also with Ctrl+Z, or in another place.
    if (said?.verb === "undo" && store.ai.latest(said.action!).status === "undone") said = { text: "Undone" };
    const off = store.offline ? { attrs: { "aria-disabled": "true" } } : {};
    return [
      ...(step ? [el("section", "part-step", [
        el("h2", "", titleOf(step)),
        !!step.goal?.reason && el("p", "", step.goal.reason),
        el("div", "part-actions", [
          el("button", "btn-primary", step.tool === "tasks_update" ? "Set due date" : "Add task", { press: `apply:${step.id}`, ...off }),
          el("button", "btn-quiet", "Dismiss", { press: `reject:${step.id}`, ...off }),
          !!more.length && el("span", "part-more", `${more.length} more`)
        ])
      ], { attrs: { "aria-label": "Next step" } })] : []),
      ...(said ? [el("p", "part-said", [
        el("span", "", said.text),
        !!said.verb && el("button", "btn-quiet small", "Undo", { press: "undo" })
      ], { attrs: { role: "status" } })] : [])
    ];
  }

  // Why it doesn't run, with where to put that right.
  function stopped(k: GoalKeeper): [string, Node?] | null {
    const link = (text: string, press: string) => el("button", "part-link", text, { press });
    if (k.state === "encrypted") return ["Can't read end-to-end encrypted goals"];
    if (!store.aiEnabled) return ["AI is off", link("Open settings", "go:settings/behaviour")];
    if (k.state === "no_model") return ["No AI model", link("Add a model", "go:settings/models-and-tools/models")];
    if (k.state === "all_paused") return ["All background work is paused", link("Open workflows", "go:workflows")];
    if (!k.on) return null;
    if (k.state === "paused") return ["Paused in Workflows"];
    if (k.state === "removed") return ["Goal keeper was removed"];
    return null;
  }

  function checked(k: GoalKeeper) {
    if (!k.checked_at) return "Not checked yet";
    const at = dayOf(new Date(k.checked_at), store.timezone);
    const time = fmtTime(k.checked_at, String(store.pref("time_format") || "24h"), store.timezone);
    const on = at === today() ? "today" : day(at);
    return `${k.failed ? "Couldn't check" : "Checked"} ${on} at ${time}`;
  }

  function keeperPart(): Node[] | null {
    const head = (kids: (Node | false)[]) => el("div", "part-head", [el("h2", "", "Goal keeper"), ...kids]);
    if (!keeper) {
      if (store.offline || failed) return [head([]), el("p", "", store.offline ? "Needs a connection" : "Couldn't be loaded")];
      return [head([])];
    }
    const k = keeper;
    const why = stopped(k);
    const fixed = !store.aiEnabled || ["encrypted", "no_model", "all_paused"].includes(k.state);
    const works = k.on && !why;
    const off = busy || store.offline || (fixed && !k.on);
    const history = works ? k.earlier : [];
    return [
      head([k.state !== "encrypted" && el("button", "ext-switch", [el("span", "ext-switch-thumb")], {
        press: "switch", attrs: { role: "switch", "aria-checked": String(works), "aria-label": "Goal keeper", ...(off ? { "aria-disabled": "true" } : {}) }
      })]),
      el("p", "", [el("span", "", store.offline ? "Needs a connection" : why ? why[0] : works ? checked(k) : OFFER), !store.offline && !!why && why[1]]),
      ...(history.length ? [el("details", "", [
        el("summary", "", "Earlier suggestions"),
        el("ul", "", history.map((e) => el("li", "", [el("span", "", e.due_on ? `${e.text} by ${day(e.due_on)}` : e.text), el("span", "part-more", OUTCOMES[e.outcome])])))
      ])] : [])
    ];
  }

  const openOf = (value: unknown) => (Array.isArray(value) ? value : []).flatMap((v) => {
    const id = idOf(v);
    const task = id && mayRead(id) && openTask(id);
    return task ? [task] : [];
  });

  function tasksPart(value: unknown): Node[] | null {
    const open = openOf(value);
    if (!open.length) return null;
    return [el("ul", "part-tasks", open.map((t) => el("li", "", [
      el("button", "check-btn", undefined, { press: `done:${t.id}`, svg: CHECK, attrs: { "aria-label": `Mark ‘${t.title}’ done` } }),
      el("button", "part-title", t.title, { press: `task:${t.id}` }),
      !!t.due_on && el("span", "part-more", day(t.due_on))
    ])))];
  }

  // `take`: the keyboard is in the app, and goes to the page.
  function draw(take = false) {
    if (gone || pressing) return;
    const trees = specs.map((spec) => {
      if (spec?.kind === "tasks") return tasksPart(spec.value);
      if (spec?.kind === "facts") {
        const tree = spec.value === factsOf ? [...merged!.tree(), ...(facts!.tree() ?? [])] : [];
        return tree.length ? tree : null;
      }
      if (!goal || spec?.value !== goal) return null;
      return spec.kind === "goal-step" ? stepPart() : spec.kind === "goal-keeper" ? keeperPart() : null;
    });
    drawn(goal && specs.some((s) => s?.kind === "goal-step" && s.value === goal) ? steps()[0]?.id : undefined);
    const message = JSON.stringify({ path, trees });
    // After a press the frame waits for an answer, changed or not.
    if (message === sent && !focus.length) return;
    sent = message;
    post({ t: "parts", path, trees, focus, take });
    focus = [];
  }

  async function read() {
    const id = goal;
    if (!id || store.offline) return;
    const now = await store.api.goalKeeper(id).catch(() => null);
    if (gone || goal !== id) return;
    failed = !now;
    if (now) keeper = now;
    draw();
  }

  // The view counts tasks, so it is drawn again when one it could count
  // changed.
  const tasksNow = () => [...store.tasks.values()].map((t: Task) => `${t.id}${t.status}${t.due_on ?? ""}${t.project_id ?? ""}${t.title}${t.tags?.join() ?? ""}`).join();

  function changed() {
    if (!specs.length) return;
    if (specs.some((s) => s?.kind === "tasks")) {
      const now = tasksNow();
      if (tasksSeen && now !== tasksSeen) redraw();
      tasksSeen = now;
    }
    if (wasOffline && !store.offline) void facts?.read();
    wasOffline = store.offline;
    merged?.read();
    // Asked again when a change for the goal was decided, here or on another
    // device, and when the connection is back.
    const key = [store.offline, store.ai.goalReads, ...[...store.ai.actions.values()].filter((a) => a.goal?.id === goal).map((a) => a.id + a.status)].join();
    if (goal && key !== askedFor) { askedFor = key; void read(); }
    draw();
  }

  async function toggle() {
    const k = keeper;
    const id = goal;
    if (!k || !id || busy) return;
    busy = true;
    said = null;
    const on = !(k.on && !stopped(k));
    await attempt(async () => {
      if (on && k.state === "removed") await ensurePack(store.api, SLUG, k.agent_id);
      if (on && k.state === "paused" && k.workflow_id) await store.api.updateWorkflow(k.workflow_id, { enabled: true });
      const now = await store.api.switchGoalKeeper(id, on);
      if (goal === id) keeper = now;
      await store.ai.loadProposals(true);
    });
    busy = false;
    void read();
  }

  async function decide(verb: "apply" | "reject", id: string) {
    const action = store.ai.actions.get(id);
    if (!action || action.goal?.id !== goal) return;
    if (await decideWithUndo(store, action, verb) && store.ai.latest(action).status !== "proposed") {
      const text = verb === "reject" ? "Dismissed" : action.tool === "tasks_update" ? "Due date set" : "Task added";
      said = { text, action, verb: verb === "reject" ? "reopen" : "undo" };
    }
  }

  async function undo() {
    if (!said?.action || !said.verb) return;
    const { action, verb } = said;
    if (verb === "undo") return void await decideWithUndo(store, action, verb);
    const [error] = await store.ai.bulk(`goal:${goal}`, [store.ai.latest(action)], verb);
    if (error) return void await attempt(() => { throw new Error(error.error); });
    said = null;
  }

  return {
    show(markup: string, at: string) {
      if (at !== path) said = null;
      // Only for Goals: another extension could hide a part and lay it over a
      // button of its own, so that a press there ticks a task.
      specs = extensionId === GOALS || FACTS.includes(extensionId) ? partsOf(markup).map((s) => ((s?.kind === "facts") === (extensionId !== GOALS) ? s : null)) : [];
      path = at;
      const named = idOf(specs.find((s) => s?.kind.startsWith("goal-"))?.value);
      if (named !== goal) { goal = named; keeper = null; failed = false; askedFor = ""; }
      const about = idOf(specs.find((s) => s?.kind === "facts")?.value);
      if (about !== factsOf) {
        facts?.end();
        factsOf = about;
        merged = about ? mergedLine(store, extensionId as "people" | "entities", about, draw) : null;
        facts = about ? factList(store, `${extensionId}/${about}`, "h2", nav.go, (next) => { if (next) focus = next; draw(!!next); }) : null;
      }
      void facts?.read();
      merged?.read();
      sent = "";
      if (!specs.length) drawn(undefined);
      changed();
    },
    changed,
    async press(name: string, at?: PressedAt) {
      if (name.startsWith("fact-menu:")) return void facts?.press(name, at && { ...at, back: () => { at.back(); focus = [name]; draw(true); } });
      if (name === MERGED) {
        await merged?.press();
        focus = [MERGED];
        return draw(true);
      }
      const [verb, ...rest] = name.split(":");
      const id = rest.join(":");
      const generation = store.generation;
      pressing++;
      try {
        if (verb.startsWith("fact-")) focus = facts?.press(name, at) ?? [];
        else if (verb === "go") nav.go(id);
        else if (verb === "task") nav.task(id);
        else if (verb === "done") {
          const open = specs.flatMap((s) => (s?.kind === "tasks" ? openOf(s.value) : []));
          const at = open.findIndex((t) => t.id === id);
          if (at < 0) return;
          focus = [open[at + 1], open[at - 1]].flatMap((t) => (t ? [`done:${t.id}`] : []));
          await finishTask(store, id);
        }
        else if (store.offline) return;
        else if (verb === "switch") await toggle();
        else if (verb === "undo") await undo();
        else if (verb === "apply" || verb === "reject") await decide(verb, id);
      } finally {
        pressing--;
        if (!focus.length) focus = ["undo", ...steps().slice(0, 1).map((s) => `apply:${s.id}`), "switch"];
        if (!store.stale(generation)) draw();
      }
    },
    end() { gone = true; facts?.end(); }
  };
}
