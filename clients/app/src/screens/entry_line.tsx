import { createEffect, createMemo, createSignal, For, type JSX, on, Show } from "solid-js";
import { CircleCheck, CircleHelp, FilePen, FileText, Folder, Link2, MessageSquare, User, Workflow } from "lucide-solid";
import { ApiError } from "../api";
import { askedWords, followAsked } from "../asked_run";
import { blocksOf, isDraftAction, isSentNotification, itemLabel, sentText, summaryText } from "../ai_session";
import type { CaptureMessage } from "../capture";
import { filingReason, type Filed } from "../filing";
import { changeText } from "../done_words";
import { noteTitle } from "../format";
import { plainText } from "../markdown";
import { proseDates } from "../note_dates";
import { attempt, notice } from "../notify";
import { useStore } from "../solid";
import { isLocal, type Store } from "../store";
import type { AiAction, AiBlock, AiRun, CalendarEvent, Page, Task } from "../types";
import type { Nav } from "./shell";
import { Button } from "../ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { decideWithUndo } from "../ui/proposal-row";
import { ResultRow, Results, type ResultRowProps, type ResultsProps } from "../ui/result-row";
import { ActionArgs, hasDetails } from "./ai_args";
import { showChange } from "./ai_inline";
import { coveredWords, leftOut } from "./covered_line";
import { madeOf, type Made, wordsOf as rowWords } from "./entry_rows";
import { movePage, moveDestinations } from "./page_tree";
import { type Fold, shows } from "./today_tray";
import { openAgain, WhichPeople } from "./which_person";
import { answer, type Which } from "../which_person";
import "../styles/entry_line.css";

// Words that say nothing new beside the changes themselves.
const PLAIN = new Set("a an the and to in on under of for your my it this i i've ive have also new note notes list section page task tasks event events entry entries item items".split(" "));
const ADDED = ["added", "saved", "created", "put", "noted"];
const wordsOf = (text: string) => text.toLowerCase().replace(/’/g, "'").match(/[\p{L}\p{N}]+(?:'\p{L}+)*/gu) ?? [];

// Whether the AI's sentence only repeats the changes of its run: each sentence
// starts with what a change did ("Added"), and every other word is in the line,
// in PLAIN, or in both what the person wrote and what a change saved. Any other
// word, number or sign, a question and a "not" keep the sentence.
export function onlyRepeats(text: string, actions: AiAction[], said: string) {
  const plain = text.replace(/\*\*|`/g, "").trim();
  if (!actions.length || !/^[\p{L}\p{N}\s.,;:!'’"“”()–—-]+$/u.test(plain)) return false;
  const told = actions.map((a) => changeText(a, true));
  const verbs = new Set(told.map((t) => wordsOf(t)[0] ?? ""));
  if (verbs.has("added") || verbs.has("new")) for (const verb of ADDED) verbs.add(verb);
  verbs.delete("new");
  const saved = new Set(actions.flatMap((a) => Object.values(a.arguments).flat()).flatMap((value) => (typeof value === "string" ? wordsOf(value) : [])));
  // The line doesn't show an amount, which the AI can get wrong.
  const kept = wordsOf(said).filter((word) => saved.has(word) && !/\p{N}/u.test(word));
  const known = new Set([...PLAIN, ...verbs, ...kept, ...[...told, ...actions.map(summaryText)].flatMap(wordsOf)]);
  for (const word of known) if (/^(not?|never|only|already|except|without|instead|but|cannot)$|n't$/.test(word)) known.delete(word);
  return plain.split(/[.!]+(?=\s|$)/).map(wordsOf).filter((words) => words.length).every((words) => verbs.has(words[0]!) && words.every((word) => known.has(word)));
}

const lookup = <T,>(store: Store, map: Map<string, T>, id: string | null) => (id ? map.get(store.serverId(id)) ?? map.get(id) : undefined);

function folderTrail(store: Store, page: Page) {
  const names: string[] = [];
  for (let p = page.parent_id ? store.pages.get(page.parent_id) : undefined; p && names.length < 8; p = p.parent_id ? store.pages.get(p.parent_id) : undefined) names.unshift(p.title || "Untitled");
  return names;
}

// Where the AI filed an entry, as a row.
function filedRow(store: Store, f: Filed, nav: Pick<Nav, "page" | "task">): Row {
  const guess = f.guess ? ", a guess" : "";
  if (f.task) {
    const { id } = f.task, task = store.knownTask(store.serverId(id));
    const project = task?.project_id ? store.projects.get(task.project_id)?.name : undefined;
    return { key: "filed", icon: CircleCheck, name: task?.title || f.title || "Task", state: `In ${project ?? "a project"}${guess}`, onOpen: task && (() => nav.task(task.id)) };
  }
  const page = lookup(store, store.pages, f.pageId);
  const trail = page ? folderTrail(store, page).join(" / ") : "";
  return {
    key: "filed", icon: f.recipe ? Folder : FileText, name: page ? noteTitle(page) : f.title || "Entry",
    state: `${f.recipe ? "Filed to Recipes" : trail ? `Filed to ${trail}` : "Filed"}${guess}`, note: (page && filingReason(store, page.parent_id, f)) || undefined, onOpen: page && (() => nav.page(page.id))
  };
}

// Moves what was filed on a guess to another folder.
function MoveFiled(props: { store: Store; nav: Pick<Nav, "page">; id: string; filed: Filed; name: string }) {
  const places = () => moveDestinations(props.store, props.filed.appended == null ? lookup(props.store, props.store.pages, props.filed.pageId) ?? null : null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} variant="link" tone="quiet" size="sm" aria-label={props.name}>Move</DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={places()}>{(d) => (
          <DropdownMenuItem onSelect={() => attempt(() => props.store.captureChat.moveFiled(props.id, d.id, (id, parent) => movePage(props.store, id, parent), (id) => props.nav.page(id)))}>{d.label}</DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

interface Row extends Pick<ResultRowProps, "icon" | "name" | "state" | "was" | "note" | "tone" | "onOpen"> {
  key: string;
  // Of a record that nothing opens: its name shows what was sent.
  details?: AiAction;
  undo?: (() => Promise<unknown>) | undefined;
  action?: { label: string; run: () => void };
}

// What came of an entry: a row for each record, as it is now, with its Undo;
// under them what is no record, such as an answer, and the changes that wait
// or failed, with their own buttons. One button closes it all to a line.
export function EntryLine(props: {
  store: Store; nav: Pick<Nav, "go" | "page" | "task">;
  // The entry's time, which tells its controls apart by name.
  at: string;
  // The person's words.
  said: string;
  message: CaptureMessage | undefined;
  // What the AI answered, for an entry that it read.
  fold: Fold | undefined;
  covered: ReturnType<Fold["covered"]>;
  // The tasks made from it without the AI, how many there are when this device
  // can't name them, and the way back from the one made here.
  tasks: Task[]; made: number; untask: (() => Promise<unknown>) | undefined;
  // The workflow that it asked for.
  asked: JSX.Element;
  // Its names that fit several people. `alone`: nothing else came of it.
  which: Which[]; alone: boolean; later: number;
  open: boolean; onToggle: () => void;
  focusBox: () => void;
}) {
  const store = useStore(props.store);
  let root!: HTMLDivElement;
  const entry = () => `entry at ${props.at}`;
  followAsked(props.store, () => props.message?.workflow);
  const runs = () => props.fold?.runs() ?? [];
  const latest = createMemo(() => runs().flatMap((r) => r.actions).map((a) => store().ai.latest(a)));
  // Made, or made and taken back. A draft and a notification are no such row.
  const settled = (a: AiAction) => (a.status === "applied" || a.status === "undone") && !isDraftAction(a);
  // What a choice of a person saved is in the row of that choice.
  const chosen = (a: AiAction) => props.which.some((w) => w.actions.includes(a.id));
  const inRows = createMemo(() => latest().filter((a) => settled(a) && !isSentNotification(a) && !chosen(a)));
  const waits = (status: AiAction["status"]) => latest().filter((a) => a.status === status && !(a.auto_apply && status === "proposed"));

  // The records that this device doesn't hold, such as an event months away,
  // by id; null for one that is gone. Asked for once for each of its changes.
  const [found, setFound] = createSignal<ReadonlyMap<string, Task | CalendarEvent | null>>(new Map());
  const asked = new Set<string>();
  const held = (made: Made) => (made.kind === "task" ? store().knownTask(made.id) : store().eventNow(made.id));
  const recordOf = (made: Made) => held(made) ?? found().get(made.id);
  const rows = createMemo(() => madeOf(store(), inRows()));
  createEffect(() => {
    const { api, generation, offline } = store();
    for (const made of rows()) {
      const last = made.actions.at(-1)!, key = `${made.id} ${last.id} ${last.status}`;
      if ((made.kind !== "task" && made.kind !== "event") || last.status !== "applied" || offline || isLocal(made.id)) continue;
      // One that goes from this device is asked for again.
      if (held(made)) { asked.delete(key); continue; }
      if (asked.has(key)) continue;
      asked.add(key);
      const keep = (record: Task | CalendarEvent | null) => { if (!props.store.stale(generation)) setFound((all) => new Map(all).set(made.id, record)); };
      // Deleted here, and the server may not know it yet.
      if (props.store.heldBack(made.id)) { keep(null); continue; }
      void (made.kind === "task" ? api.task(made.id) : api.event(made.id)).then(keep, (e) => { if (e instanceof ApiError && e.status === 404) keep(null); });
    }
  });

  const openOf = (made: Made, record: ReturnType<typeof recordOf>, gone: boolean) => {
    const last = made.actions.at(-1)!;
    if (made.kind === "task") return record ? () => props.nav.task(made.id) : undefined;
    if (made.kind === "page") return store().pages.has(made.id) ? () => props.nav.page(made.id) : undefined;
    if (made.kind === "event") {
      const event = record as CalendarEvent | null | undefined;
      if (!event || event.locked) return undefined;
      return () => void attempt(async () => (await import("./calendar")).eventEditor(props.store, { event }));
    }
    return gone ? undefined : () => { if (!showChange(props.store, props.nav, last)) setShown((id) => (id === made.key ? null : made.key)); };
  };
  // The row whose details show.
  const [shown, setShown] = createSignal<string | null>(null);

  // Takes back changes, those of the last answer first, as it can use what an
  // earlier one made. One alone goes by its own way, which Ctrl+Z shares.
  const takeBack = async (actions: AiAction[]) => {
    const left = actions.filter((a) => a.status === "applied" && a.undoable);
    if (left.length === 1) return void await decideWithUndo(props.store, left[0]!, "undo");
    const here = props.store.ai.fromHere();
    const failed = [];
    for (const run of [...runs()].reverse()) {
      const list = left.filter((a) => run.actions.some((of) => of.id === a.id));
      if (list.length && here()) failed.push(...await props.store.ai.bulk(`${run.id}:undo`, list, "undo"));
    }
    // Here the line under the rows says why.
    if (failed[0] && !here()) notice({ kind: "failed", text: failed[0].error });
  };
  const undoable = (actions: AiAction[]) => actions.some((a) => a.status === "applied" && a.undoable);

  // What the app did with the entry itself, each with its own way back.
  const own = createMemo((): Row[] => {
    const m = props.message, chat = store().captureChat, openNote = (id: string) => props.nav.page(id);
    const out: Row[] = [];
    if (m?.linked) out.push({ key: "linked", icon: Link2, name: m.linked.names.join(", "), state: "Linked", undo: () => chat.unlink(m.id, openNote) });
    for (const w of props.which) if (w.answer) out.push({ key: `which:${w.key}`, icon: w.made ? User : Link2, ...w.answer, undo: async () => { await answer(props.store, w, null); openAgain(w, props.later); } });
    if (m?.saved) out.push({ key: "saved", icon: Folder, name: m.saved.names.join(", "), state: "Filed", undo: () => chat.unsave(m.id) });
    if (m?.filed) out.push({ ...filedRow(store(), m.filed, props.nav), undo: () => chat.unfileMessage(m.id, openNote) });
    return out;
  });
  // The question of the last answer, while its card in Needs you shows it.
  const lead = () => props.fold?.lead();
  const question = () => props.fold?.latest()?.question;

  const list = createMemo((): Row[] => {
    const s = store(), made = rows(), same = (a: string, b: string) => s.serverId(a) === s.serverId(b);
    const covers = (row: Made) => props.covered.find((t) => row.kind === "task" && same(t.id, row.id));
    const out: Row[] = [];
    const ask = lead() && question();
    if (ask) out.push({ key: "question", icon: CircleHelp, tone: "ask", name: proseDates(ask.text), note: ask.options.length ? `${ask.options.length} ${ask.options.length === 1 ? "choice" : "choices"} in Needs you` : "In Needs you", action: { label: "Answer", run: () => lead()?.() } });
    for (const t of props.covered) {
      if (made.some((row) => covers(row)?.id === t.id && row.actions.some((a) => a.status === "applied"))) continue;
      out.push({ key: `covered:${t.id}`, icon: CircleCheck, ...coveredWords(s, t), onOpen: () => props.nav.task(t.id) });
    }
    // One that the AI changed or named as well has that row.
    const quick = (id: string) => props.tasks.some((t) => same(t.id, id));
    for (const task of props.tasks) {
      if (made.some((row) => row.kind === "task" && same(row.id, task.id)) || props.covered.some((t) => same(t.id, task.id))) continue;
      const words = rowWords(s, { key: "", kind: "task", id: task.id, actions: [MADE] }, task);
      out.push({ ...words, key: `task:${task.id}`, onOpen: () => props.nav.task(task.id), undo: props.tasks.length === 1 ? props.untask : undefined });
    }
    for (const row of made) {
      const record = recordOf(row), words = rowWords(s, row, record), covered = covers(row);
      const last = row.actions.at(-1)!;
      // Taken back, it is the covered task again.
      if (covered && words.tone) continue;
      out.push({
        ...words, key: row.key, note: covered ? leftOut(covered) : words.note, onOpen: openOf(row, record, !!words.tone),
        ...(shown() === row.key && { details: last }), undo: undoable(row.actions) ? async () => { await takeBack(row.actions); if (quick(row.id) && props.tasks.length === 1) await props.untask?.(); } : undefined
      });
    }
    return [...out, ...own()];
  });
  const keys = createMemo(() => list().map((r) => r.key), undefined, { equals: (a, b) => a.join("\n") === b.join("\n") });

  // The pressed Undo goes: the next one takes the focus, else Reply or the
  // button that closes the rows.
  const pressUndo = async (e: MouseEvent, run: () => Promise<unknown>) => {
    const button = e.currentTarget as HTMLElement;
    const undos = () => [...root.querySelectorAll<HTMLElement>(".uc-result-act")];
    const at = undos().indexOf(button);
    await attempt(run);
    if (button.isConnected || document.activeElement?.matches("input, textarea")) return;
    const next = undos()[at] ?? undos().at(-1) ?? root.querySelector<HTMLElement>(".uc-choices button") ?? root.querySelector<HTMLElement>(".uc-result-foot > button");
    if (next?.isConnected) next.focus({ preventScroll: true });
    else props.focusBox();
  };
  const undos = () => list().filter((r) => r.undo);
  const undoAll = async () => {
    for (const row of own()) await attempt(row.undo!);
    if (props.untask && props.tasks.length === 1) await attempt(props.untask);
    await takeBack(inRows());
  };

  // What the last Undo left in place, and why.
  const kept = () => runs().flatMap((run) => [...store().ai.bulks].flatMap(([key, b]) => (key.startsWith(`${run.id}:`) && b.verb === "undo" && !b.running ? b.failed : [])))
    .filter((f) => store().ai.latest(f.action).status === "applied");
  // An accepted change goes to its row, and the focus with it.
  createEffect(on(() => inRows().length, (n, was = 0) => {
    if (n > was && root?.contains(pressed) && !pressed?.isConnected) root.querySelector<HTMLElement>(".uc-result-act")?.focus({ preventScroll: true });
  }, { defer: true }));
  let pressed: Element | null = null;

  // The changes of each run that are no rows, for today's own card of them.
  const rest = createMemo(() => {
    const now = new Map(latest().map((a) => [a.id, a]));
    return new Map(runs().map((run) => [run.id, run.actions.filter((a) => !settled(now.get(a.id) ?? a))] as const));
  });
  const over = () => latest().every((a) => settled(a) || a.status === "rejected" || a.status === "replaced");
  const skip = (run: AiRun, block: AiBlock) => {
    if (block.type === "covered") return true;
    if (block.type === "proposals") return !rest().get(run.id)?.length;
    // A dismissed one asks nothing any more.
    if (block.type === "question") return !!run.question?.dismissed || (!!lead() && run.id === props.fold?.latest()?.id);
    return block.type === "text" && run.status === "done" && over() && onlyRepeats(block.text, run.actions, props.said);
  };
  const talks = () => !!props.fold && (props.fold.unread() || runs().some((run) => run.status === "running" || run.status === "failed"
    || (rest().get(run.id)?.length ?? 0) > 0 || store().ai.draftIds(run).length > 0 || blocksOf(run).some((b) => shows(b) && !skip(run, b))));
  const sent = () => latest().filter(isSentNotification);
  const uncounted = () => (props.tasks.length ? 0 : props.made);

  // What the closed line says: first what waits for the member.
  const line = createMemo((): ResultsProps["line"] => {
    const [first, ...more] = list(), run = props.fold?.latest();
    const named = first && { icon: first.icon, name: first.name };
    const waiting = waits("proposed"), failed = waits("failed");
    const ask = props.fold?.asks() && question();
    if (ask) return { icon: CircleHelp, state: proseDates(ask.text) };
    const sending = props.fold?.replies().some((o) => !o.run && !o.error);
    if (run?.status === "running" || sending) return { ...(named ?? { icon: MessageSquare }), state: "Working…" };
    const todo = [run?.status === "failed" && "Not finished", waiting.length && `${waiting.length} to review`, failed.length && `${failed.length} failed`].filter(Boolean).join(", ");
    const todoName = waiting[0] ?? failed[0];
    if (todo) return { ...(named ?? { icon: FileText, name: todoName && itemLabel(todoName) }), state: todo };
    if (props.fold?.unread()) return { ...(named ?? { icon: MessageSquare }), state: "Not finished" };
    const workflow = props.message?.workflow;
    if (workflow && (workflow.state === "ask" || !first)) return { icon: Workflow, name: workflow.name, state: askedWords(store(), workflow) };
    if (named) return { ...named, state: more.length ? `and ${more.length} more` : first.state || first.note };
    if (uncounted()) return { icon: CircleCheck, state: tasksAdded() };
    const [draft] = runs().flatMap((r) => store().ai.draftIds(r));
    if (draft) return { icon: FilePen, name: noteTitle(store().pages.get(store().serverId(draft))), state: "Draft" };
    const sheet = runs().flatMap(blocksOf).filter((b) => b.type === "sheet").at(-1);
    if (sheet) return { icon: MessageSquare, name: sheet.title };
    const text = runs().flatMap((r) => blocksOf(r).filter((b) => "text" in b && !!b.text?.trim() && shows(b) && !skip(r, b))).at(-1);
    if (text && "text" in text && text.text) return { icon: MessageSquare, name: plainText(text.text).replace(/\s+/g, " ") };
    return { icon: MessageSquare, state: sent().length ? sentText(sent().length) : latest().some((a) => a.status === "rejected") || run?.question ? "Dismissed" : "Reply" };
  });
  const tasksAdded = () => (uncounted() === 1 ? "Task added" : `${uncounted()} tasks added`);
  const reply = () => props.fold?.reply();
  const guess = () => { const f = props.message?.filed; return f?.guess && !f.task && !f.recipe ? f : undefined; };
  const foot = () => undos().length > 1 || !!reply() || !!guess();

  return (
    <div class="tray-done" ref={root} onPointerDown={(e) => { pressed = e.target as Element; }} onKeyDown={(e) => { pressed = e.target as Element; }}>
      <Show when={!props.alone || list().length}><Results open={props.open} onToggle={() => props.onToggle()} line={line()} of={entry()} listed={list().length > 0}
        rows={<For each={keys()}>{(key) => {
          const row = createMemo<Row>((had) => list().find((r) => r.key === key) ?? had!);
          return (
            <ResultRow icon={row().icon} name={row().name} state={row().state} was={row().was} note={row().note} tone={row().tone} onOpen={row().onOpen} openLabel={`${row().name}, ${entry()}`}
              action={row().undo ? { label: "Undo", name: `Undo ${row().name}, ${entry()}`, run: (e) => void pressUndo(e, row().undo!) } : row().action && { ...row().action!, name: `Answer ${row().name}, ${entry()}` }}>
              <Show when={row().details}>{(action) => <Show when={hasDetails(action(), props.store)}><div class="ai-args"><ActionArgs action={action()} store={props.store} /></div></Show>}</Show>
            </ResultRow>
          );
        }}</For>}
        footed={foot()} foot={<>
          <Show when={undos().length > 1}><Button variant="link" tone="quiet" size="sm" aria-label={`Undo all, ${entry()}`} onClick={(e: MouseEvent) => void pressUndo(e, undoAll)}>Undo all</Button></Show>
          <Show when={guess()}>{(filed) => <MoveFiled store={props.store} nav={props.nav} id={props.message!.id} filed={filed()} name={`Move, ${entry()}`} />}</Show>
          <Show when={reply()}>{(run) => <Button variant="link" tone="quiet" size="sm" aria-label={`Reply, ${entry()}`} onClick={() => run()()}>Reply</Button>}</Show>
        </>}>
        <Show when={uncounted()}><p class="tray-quiet">{tasksAdded()}</p></Show>
        <For each={sent()}>{(a) => <p class="tray-quiet">{summaryText(a)} Sent</p>}</For>
        {props.asked}
        <Show when={kept().length}><p class="tray-quiet tray-kept" role="status">Couldn't undo {kept().map((f) => `“${changeText(store().ai.latest(f.action))}”`).join(", ")}: {kept()[0]!.error}</p></Show>
        <Show when={talks()}><div class="tray-reply">{props.fold!.talk(skip, (run) => rest().get(run.id))}</div></Show>
      </Results></Show>
      <WhichPeople store={props.store} list={props.which.filter((w) => !w.answer)} of={entry()} later={props.later} answered={() => root.querySelector<HTMLElement>(".uc-result-act")?.focus({ preventScroll: true })} />
    </div>
  );
}

// A task that no change of the AI made, read as one that is new.
const MADE = { id: "", tool: "tasks_create", summary: "", arguments: {}, status: "applied", error: null, remote: false, server: null, undoable: false, client: null, created_at: "" } satisfies AiAction;
