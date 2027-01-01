import { createEffect, createMemo, createRenderEffect, createResource, createSignal, createUniqueId, For, Index, type JSX, lazy, on, onCleanup, onMount, Show, Suspense, type Signal } from "solid-js";
import { ArrowRight, Check, ChevronDown, CircleCheck, MessageSquare, Plus, X } from "lucide-solid";
import { withKeys } from "../shortcuts";
import { addLine, draftOf, hasDraft } from "../ai_drafts";
import { answeredText, busyLine, doneText, groupActions, isSentNotification, sentText, statusNow } from "../ai_session";
import { useStore } from "../solid";
import { type CoveredBlock, CoveredLine } from "./covered_line";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, AiBlock, AiRun, CalendarEvent, Page, Task, Workflow } from "../types";
import { Superseded } from "../api";
import { changeTaskNotes, isAnswered, UNREAD, waitsForServer, type CaptureMessage, type SentAddress } from "../capture";
import type { Filed } from "../filing";
import type { NoteLine } from "../line_task";
import { replaceLink, splitFiles, type NoteEdit, type Upload } from "../attachments";
import { kindOf, newPiece, overLimit } from "../capture_kinds";
import { notesSealed } from "../suggest_setting";
import { EntryFiles } from "./entry_files";
import { fmtDate, fmtDay, fmtTimeOfDay, localDay, noteTitle } from "../format";
import { movePage, moveDestinations } from "./page_tree";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "../ui/dropdown-menu";
import { addedEvent, addedTasks, attempt, errorText, notice, silentUndo, taskEditedSince, together } from "../notify";
import { CaptureConsent, LinksConsent } from "./capture_consent";
import { Button } from "../ui/button";
import { Chip } from "../ui/chip";
import { Composer } from "../ui/composer";
import { IconButton } from "../ui/icon-button";
import { createHoverPopover, Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { ReadingChips } from "../ui/reading-chips";
import { NARROW, useMedia } from "../ui/responsive";
import { journalAuthor, journalEntries, journalEntry, entryAnchor, withJournalEntry, linesOutsideJournal } from "../journal";
import { LINK_LINE, linkWords, shownWords } from "../journal_links";
import { ownMenu } from "../menu_target";
import { openExternal } from "../platform";
import { lineNow } from "../box_marks";
import { hideCovered, keepEnd, keepHeight, wholeLines } from "../lib/keep_end";
import { wasmLoaded, wasmReady } from "../wasm";
import { composerReadings, eventAttrs, readTasks, taskAttrs, tasksFor, workflowDraftQuery, type ReadingId, type Readings } from "../composer_readings";
import type { Landed } from "./landed";
import { hostFor } from "../extensions/hosts";
import type { ExtensionReading } from "../extensions/host";
import { anchoredAsk, askMode, setAskMode, sheetAnswer } from "../ask_mode";
import { screenContext } from "../screen_context";
import { sealedNotes, TextSent } from "./text_sent";
import { foundNotes } from "../found_notes";
import { personKey } from "../suggest_setting";
import { laterDismissed, laterKey, setCardToShow } from "../needs";
import { CARD, holderOf, PAST, questionKey } from "../one_place";
import { boxEmptied, replyInTray, restoreReplies, sendAnswer, sendReply, stopReplying, trayReplying } from "../unsent_replies";
import { joinDraft, newTrayDraft, trayFor, type TrayDraft } from "../tray_draft";
import { Facts } from "~/ui/facts";

const FileTools = lazy(() => import("./file_tools"));
// Imported when an answer shows: the home page draws this tray, and must not
// load the AI bar with it.
const Answer = lazy(() => import("./ai_bar").then((m) => ({ default: m.Answer })));
// Imported with the first entry whose changes are all done.
const EntryLine = lazy(() => import("./entry_line").then((m) => ({ default: m.EntryLine })));
// Imported with the first record the box makes.
const TrayLength = lazy(() => import("./tray_length"));
const LandedLine = lazy(() => import("./landed").then((m) => ({ default: m.LandedLine })));
// Imported with the first workflow that an entry asks for.
const WorkflowLine = lazy(() => import("./workflow_line"));
// Imported with the first question the box asks.
const AnswerCard = lazy(() => import("./ai_answer").then((m) => ({ default: m.AnswerCard })));

// Whether the tray shows a block of an answer. The rest are for the app.
export const shows = (b: AiBlock) => !/^(not_journal|filing|workflow|journal|covered|sheet_at)$/.test(b.type) && !(b.type === "text" && !b.text.trim());

const readingId = (r: ExtensionReading) => `ext:${r.extensionId}:${r.keyword}` as const;

// `text`: the words typed so far, which stay with their question. `error`:
// why they weren't sent. `stop`: the name of the button that ends it. `calm`: it
// leaves the focus where it is. `note`: what to know before answering.
export interface TrayAnswer { stop?: string; calm?: true; question: string; note?: string; label: string; placeholder: string; text: Signal<string>; error?: () => JSX.Element; send: (text: string) => Promise<boolean>; cancel: () => void }

// Whether today's tray is open as a phone's sheet. Another day's tray on the
// page is hidden while it is, so only one write box shows.
const [sheetOpen, setSheetOpen] = createSignal(false);

// The day's note: its journal entries, newest at the bottom, and the write
// box. Today's box goes to the capture chat; on another day a message is
// added to that day's note as written. Docked, it is today's tray opened
// over the bottom of any page, with a close button.
export function DayTray(props: {
  store: Store; nav: Pick<Nav, "go" | "task" | "page" | "ai" | "aiThread"> & Partial<Pick<Nav, "open">>; date: string; offset: number;
  route?: () => string; docked?: boolean; onClose?: () => void; children?: JSX.Element;
  // Docked as a phone's sheet, which system Back and "Open" close.
  sheet?: boolean;
  hidden?: boolean | undefined;
  // Only the write box, under the card whose question it answers.
  bare?: boolean | undefined;
  // After the box's words are handed to the note, with what settles once
  // they are written and any AI reply to them has ended (the launcher
  // closes then).
  onSent?: (settled: Promise<unknown>) => void;
  // A task or event the box made, in place of the line above the box.
  onMade?: (made: Landed) => void;
  // Turns the box to answering a question: its words go to `send`, which
  // resolves false to keep them in the box.
  answer?: TrayAnswer | null | undefined;
  // The day's draft, shared by the trays of the same person and workspace.
  // Without one the box keeps its words only while it is on screen.
  draft?: TrayDraft;
}) {
  const store = useStore(props.store);
  const daily = () => store().dailyNoteOf(props.date);
  const page = () => { const p = daily(); return p === "archived" ? null : p; };
  // The list leaves bodies out and keeps an old body when the note changes
  // elsewhere, so the note is fetched when shown and after each change.
  const fetched = new Set<string>();
  createEffect(() => {
    const p = page();
    const key = p && `${p.id} ${p.updated_at}`;
    if (p && key && !fetched.has(key)) { fetched.add(key); void props.store.loadPage(p.id).catch(() => {}); }
  });
  const isToday = () => props.offset === 0;
  // Another day's archived note is not written to (Store.dailyPageFor);
  // today's gets a new note, as the server makes one.
  const archived = () => !isToday() && daily() === "archived";
  const chat = () => (store(), props.store.captureChat);
  const live = () => (isToday() ? chat().messages : []);
  // Only messages written to this note: an earlier day's entry can share a
  // time. A note made on this device has its server id once sent.
  const byAnchor = createMemo(() => new Map(live().filter((m) => m.written && m.pageId && props.store.serverId(m.pageId) === page()?.id)
    .map((m) => [entryAnchor(m.written!), m] as const)));
  // Messages that never reached the note or left it, such as a failed write
  // or a message that was only tasks.
  const unwritten = () => live().filter((m) => !m.written && !m.chip);
  // Tasks made from an entry, by its stamp. Read from the tasks, so the
  // mark holds after a reload and on another device.
  const tasksByAnchor = createMemo(() => {
    const id = page()?.id;
    const out = new Map<string, Task[]>();
    if (!id) return out;
    for (const t of store().tasks.values()) {
      if (!t.source_anchor || !t.page_id || props.store.serverId(t.page_id) !== id) continue;
      out.set(t.source_anchor, [...(out.get(t.source_anchor) ?? []), t]);
    }
    return out;
  });
  // Entries that a subtask was made from, or that a proposed task is for.
  const claimed = createMemo(() => {
    const id = page()?.id;
    const from = [...[...store().subtasks.values()].flat(), ...store().ai.proposals.flatMap((a) => (a.tool === "tasks_create" ? a.arguments as Partial<Task> : []))];
    return new Set(from.flatMap((t) => (id && t.page_id && props.store.serverId(t.page_id) === id ? t.source_anchor : [])));
  });
  // The Undo of each task made here from an entry, until the tray goes.
  const [undos, setUndos] = createSignal<ReadonlyMap<string, () => Promise<boolean>>>(new Map());
  const making = new Set<string>();
  const makeTask = (anchor: string, line: () => Omit<NoteLine, "pageId" | "anchor">) => attempt(async () => {
    const pageId = page()?.id;
    if (!pageId || making.has(anchor)) return;
    making.add(anchor);
    try {
      const undo = await (await import("../line_task")).makeLineTask(props.store, () => ({ pageId, anchor, ...line() }));
      if (undo) setUndos(new Map(undos()).set(anchor, undo));
    } finally {
      making.delete(anchor);
    }
  });
  const asTask = (anchor: string): LineTask => ({ make: (line) => makeTask(anchor, line), undo: undos().get(anchor), claimed: claimed().has(anchor), openLabel, openNote: () => void openNote() });
  const restoredAt = (anchor: string) => chat().restored.find((m) => m.anchor === anchor && props.store.serverId(m.pageId!) === props.store.serverId(page()?.id ?? ""));
  // In the order they were written, one kept from an earlier day first. The
  // note's own order can differ, since an entry can be put in late. Stamps are
  // local HH:MM or HH:MM:SS, as journalEntry writes them.
  const entries = createMemo(() => {
    const rows: { anchor: string; written?: string | undefined; line?: number; day: string; text: string; message: CaptureMessage | undefined }[] =
      journalEntries(page()?.body || "").map((e) => ({ ...e, day: props.date, message: byAnchor().get(e.anchor) ?? (isToday() ? restoredAt(e.anchor) : undefined) }));
    for (const m of unwritten()) {
      const anchor = m.sent.toTimeString().slice(0, 8), day = m.day || props.date;
      rows.push({ anchor, day, text: m.text, message: m });
    }
    const order = (e: (typeof rows)[number]) => `${e.day} ${e.written ?? e.day} ${e.anchor}`;
    return rows.sort((a, b) => (order(a) < order(b) ? -1 : order(a) > order(b) ? 1 : 0));
  });
  const last = () => live()[live().length - 1];
  const all = createMemo((): CaptureMessage[] => (isToday() ? [...chat().restored, ...live()] : []));
  // The entry whose conversation a reply goes on with.
  const entryOf = (m: CaptureMessage | undefined): CaptureMessage | undefined => {
    while (m?.chip) {
      const { to } = m;
      m = to && all().find((o) => o.run?.id === to.id);
    }
    return m;
  };
  const repliesTo = (m: CaptureMessage) => all().filter((o) => o.chip && entryOf(o)?.id === m.id);
  const passed = (m: CaptureMessage) => isAnswered(all(), m);
  // Workflows asked for by a button press, which has no entry.
  const requested = () => live().filter((m) => m.chip && m.workflow);
  // A message's run answers it; one with nothing to show takes no room.
  const replyOf = (m: CaptureMessage | undefined) => {
    const run = m?.run;
    if (!run) return null;
    const shown = run.status !== "done" || !!run.reply?.trim() || !!run.blocks?.some(shows) || run.actions.length > 0 || !!run.question;
    return shown ? run : null;
  };
  const reply = () => replyOf(last());
  // A question whose card shows beside the note is answered there.
  const leadOf = (run: AiRun): (() => void) | undefined => (run.question && holderOf(questionKey(run.id))?.rank === CARD ? () => { setCardToShow(laterKey.question(run.id)); } : undefined);
  // `m`: the message that `run` answers. The entry's own line says which open
  // tasks covered it.
  const replyFor = (m: () => CaptureMessage, run: () => AiRun, skip = (b: AiBlock): boolean => b.type === "covered") => (
    <>
      <Show when={run().status === "running" && !m().error}><span aria-label="Working">…</span></Show>
      <Show when={run().status === "failed"}><span class="error">{run().error || (m().chip ? UNREAD : "The AI couldn't finish. Your words are in today's note.")}</span></Show>
      <Answer store={props.store} nav={props.nav} route={props.route || (() => "today")} run={run()} latest={!passed(m()) && run().status !== "running"}
        send={(value) => void attempt(() => sendAnswer(props.store, run(), value))} other={() => replyInTray(props.store, run(), run().question!.text)} brief whole skip={skip} />
    </>
  );
  // What an entry's own line says already.
  const lineSays = (b: AiBlock) => b.type === "covered" || b.type === "answered";
  // Each reply after an entry's first answer, and what the AI said to it.
  const repliesFor = (replies: () => CaptureMessage[], skip?: (run: AiRun, b: AiBlock) => boolean) => (
    <Index each={replies()}>{(m) => (
      <>
        <Show when={m().text}>{(text) => <p class="tray-replied">{text()}</p>}</Show>
        <Show when={m().run} fallback={<Show when={!m().error}><span aria-label="Working">…</span></Show>}>{(run) => replyFor(m, run, skip && ((b) => skip(run(), b)))}</Show>
        <Show when={m().error}>{(error) => <span class="error">{error()}</span>}</Show>
      </>
    )}</Index>
  );
  // Replies fold under their entries behind one summary line. Only one that
  // waits for an answer or a decision starts open. What the person opens or
  // closes holds for the session.
  // A question waits until the next message answers it or it is dismissed.
  const asks = (m: CaptureMessage, run: AiRun) => !!run.question && !run.question.dismissed && !laterDismissed().has(laterKey.question(run.id)) && !passed(m);
  const waiting = (m: CaptureMessage, run: AiRun) => asks(m, run) || run.actions.some((a) => {
    const now = store().ai.latest(a);
    return now.status === "proposed" && !now.auto_apply;
  });
  // An entry's changes once every one is made, or was and is undone, and nothing
  // of its conversation is still to come. They need no fold (entry_line.tsx).
  const doneOf = (m: CaptureMessage): AiAction[] | null => {
    const now = latestOf(m), { ai } = store();
    if (!now?.run || now.run.status === "running" || now.run.status === "failed" || asks(now, now.run)) return null;
    const runs = runsOf(m, m.run!), actions = runs.flatMap((r) => r.actions).map((a) => ai.latest(a));
    const changes = actions.filter((a) => !isSentNotification(a));
    return changes.some((a) => a.status === "applied" || a.status === "undone") && !changes.some((a) => a.status === "proposed" || a.status === "failed") && !runs.some((r) => ai.draftIds(r).length) ? actions : null;
  };
  const [folded, setFolded] = createSignal(0);
  // The latest message of an entry's conversation that has a run.
  const latestOf = (m: CaptureMessage) => [m, ...repliesTo(m)].filter((o) => o.run).at(-1);
  // The message that a further reply is to: one whose run failed was never read.
  const answeredBy = (m: CaptureMessage) => [m, ...repliesTo(m).filter((o) => o.run?.status !== "failed")].filter((o) => o.run).at(-1);
  // An entry's reply is open while something in it waits, and after a reply
  // sent this session, whose answer shows there.
  const isOpen = (m: CaptureMessage) => {
    const now = latestOf(m);
    if (now?.run && leadOf(now.run)) return false;
    return (folded(), chat().folds.get(m.id)) ?? (runsOf(m, m.run!).some((r) => r.blocks?.some((b) => b.type === "sheet")) || !doneOf(m) && ((!!now?.run && waiting(now, now.run)) || repliesTo(m).some((o) => o === last())));
  };
  const setOpen = (m: CaptureMessage, open: boolean) => { props.store.captureChat.folds.set(m.id, open); setFolded((n) => n + 1); };
  // Loaded with the first folded reply, so one opened draws at once and can
  // be scrolled into view.
  const fold = (m: () => CaptureMessage, run: () => AiRun): Fold => (void Answer.preload(), {
    open: () => isOpen(m()),
    done: createMemo(() => doneOf(m())),
    runs: () => runsOf(m(), run()),
    replied: () => repliesTo(m()).length > 0,
    talk: (skip) => <>{replyFor(m, run, (b) => skip(run(), b))}{repliesFor(() => repliesTo(m()), skip)}</>,
    reply: () => {
      const to = answeredBy(m());
      return to && to.run!.status !== "running" && !asks(to, to.run!) ? () => replyInTray(props.store, to.run!, to.run!.question?.text || m().text) : undefined;
    },
    lead: () => { const now = latestOf(m())?.run; return now ? leadOf(now) : undefined; },
    toggle: () => setOpen(m(), !isOpen(m())),
    made: () => runsOf(m(), run()).flatMap((r) => r.actions).flatMap((a) => (a.tool === "tasks_create" ? props.store.serverId(store().ai.latest(a).result?.id ?? "") : [])),
    covered: () => coveredIn(runsOf(m(), run())),
    summary: () => { const now = latestOf(m()); return summaryOf(now ?? m(), now?.run ?? run(), runsOf(m(), run())); },
    undo: () => {
      const groups = runsOf(m(), run()).flatMap(groupActions).map((g) => {
        const now = g.actions.map((a) => store().ai.latest(a)), waits = now.filter((a) => a.status === "proposed");
        // An opened reply has an Undo at each change, but not for a set whose
        // waiting changes all have their buttons elsewhere.
        const linked = waits.length > 0 && waits.every((a) => (holderOf(a.id)?.rank ?? PAST) < PAST);
        return { key: g.key, linked, list: now.filter((a) => a.status === "applied" && a.undoable) };
      }).filter((g) => g.list.length);
      const n = groups.reduce((sum, g) => sum + g.list.length, 0), done = doneOf(m());
      const each = isOpen(m()) && (done ? done.length > 1 && n === 1 : !groups.some((g) => g.linked));
      return groups.length ? { each, n, run: async () => {
        const here = props.store.ai.fromHere();
        // The last run first, as it can use what an earlier one made.
        const all = [];
        for (const g of groups.reverse()) if (here()) all.push(...await props.store.ai.bulk(g.key, g.list, "undo"));
        const [failed] = all;
        if (!failed) return;
        // A failure shows with Try again in the opened reply.
        if (here()) setOpen(m(), true);
        else notice({ kind: "failed", text: failed.error });
      } } : null;
    }
  });
  // The runs of an entry and of the replies to it, whose changes its line counts.
  const runsOf = (m: CaptureMessage, run: AiRun) => [run, ...repliesTo(m).flatMap((o) => o.run ?? [])];
  // The folded reply as one line: what became of its changes, else what it is.
  // `text` is empty for a reply that only says something.
  const summaryOf = (m: CaptureMessage, run: AiRun, runs: AiRun[]): Summary => {
    if (run.status === "running") return { text: "Working…", step: busyLine(run) };
    const latest = runs.flatMap((r) => r.actions).map((a) => store().ai.latest(a));
    const actions = latest.filter((a) => !isSentNotification(a));
    const of = (status: string) => actions.filter((a) => statusNow(store(), a) === status);
    const proposed = of("proposed").length, applied = of("applied"), failed = of("failed").length;
    const unfinished = run.status === "failed";
    const text = [
      leadOf(run) ? "Question in Needs you" : asks(m, run) && "Question", unfinished && "Not finished", proposed && `${proposed} to review`,
      applied.length && doneText(applied), failed && (applied.length + proposed ? `${failed} failed` : "Failed"),
      ...runs.flatMap((r) => r.blocks ?? []).map((b) => b.type === "answered" && answeredText(b))
    ].filter(Boolean).join(", ");
    if (text) return { text, error: unfinished || !!failed };
    if (actions.length && of("undone").length === actions.length) return { text: "Undone" };
    if (actions.length && of("rejected").length === actions.length) return { text: "Dismissed" };
    if (run.question) return { text: "Question" };
    return { text: latest.length && !actions.length ? sentText(latest.length) : "" };
  };
  const heading = () => props.offset === 0 ? "Today's note" : props.offset === -1 ? "Yesterday's note" : props.offset === 1 ? "Tomorrow's note" : `${fmtDate(localDay(props.date))} note`;
  const openLabel = () => `Open ${heading().replace(/^[TY]/, (c) => c.toLowerCase())}`;
  const placeholder = () => props.offset === 0 ? "Add to today's note"
    : props.offset < 0 ? `Add to ${props.offset === -1 ? "yesterday's" : "this day's"} note`
    : `Add to ${props.offset === 1 ? "tomorrow's" : "this day's"} note`;
  // A thread started about a record says which.
  const askPlaceholder = () => {
    const t = boxThread();
    if (!t) return "Ask AI";
    if (answerShown() && t.runs.length) return t.busy ? "Queue a message" : "Reply";
    return t.label ? `Ask about ${t.label}` : "Ask AI";
  };
  let input!: HTMLTextAreaElement;
  let log!: HTMLDivElement;
  const replying = createMemo((): TrayAnswer | null => {
    const r = isToday() && trayReplying(store());
    return r ? {
      question: r.to.text, label: `Reply: ${r.to.text}`, placeholder: "Reply to AI", text: r.words, error: r.error[0],
      send: async (text) => { await sendReply(props.store, r, text); return true; },
      cancel: () => stopReplying(props.store)
    } : null;
  });
  const answering = (): TrayAnswer | null => props.answer ?? replying() ?? toSheet();
  // How the box's words will be read: the person's pick, else the one
  // composerReadings picks. A pick holds until the box is emptied.
  const own = newTrayDraft();
  const box = () => props.draft ?? own;
  const toSheet = createMemo(() => (isToday() && sheetAnswer()?.(store(), box())) || null);
  const draft = () => box().text[0]();
  const picked = () => box().picked[0]();
  const setPicked = (id: ReadingId | null) => box().picked[1](id);
  // The files and links waiting in the box go to the note or to a task, never
  // to the AI.
  const pieces = () => (answering() ? [] : box().pieces[0]());
  const links = () => (answering() ? [] : box().links[0]());
  const hasPieces = createMemo(() => pieces().length + links().length > 0);
  const addLink = (url: string) => {
    setAskMode(false);
    box().links[1]((list) => [...list, { id: crypto.randomUUID(), url }]);
  };
  const addPieces = (files: File[]) => {
    setAskMode(false);
    box().pieces[1]((list) => [...list, ...files.map(newPiece)]);
  };
  function takeOut<T extends { id: string }>([list, setList]: Signal<T[]>, id: string, name: (one: T) => string) {
    const at = list().findIndex((one) => one.id === id);
    const one = list()[at];
    if (!one) return;
    setList((all) => all.filter((other) => other !== one));
    notice({ text: `Removed ${name(one)}`, undo: { run: () => { setList((all) => [...all.slice(0, at), one, ...all.slice(at)]); } } });
  }
  const removePiece = (id: string) => {
    takeOut(box().pieces, id, (piece) => piece.name);
    takeOut(box().links, id, (link) => new URL(link.url).hostname);
  };
  // A task is not end-to-end encrypted, so where notes are, a file's name
  // or a web address stays out of tasks.
  const [sealed] = createResource(() => hasPieces() && `workspace ${store().accountId}`, () => notesSealed(props.store));
  const filesInTasks = () => sealed.state === "ready" && !sealed();
  const me = Symbol();
  createEffect(() => onCleanup(joinDraft(box(), me)));
  const aiOn = () => store().aiEnabled && !!props.nav.ai;
  // Ctrl+J's ask mode. Only one tray is open to type in at a time.
  // While a conversation shows, the box is its reply field.
  const asking = () => (askMode() || answerShown()) && aiOn() && !answering() && !hasPieces();
  // The conversation that a question goes on with.
  const boxThread = () => { const { ai } = store(); return anchoredAsk() ? ai.find(ai.boxId) : ai.thread; };
  // The answer to the last question asked here, above the box.
  const answerShown = () => box().answerIn[0]() === me && !!boxThread();
  const hideAnswer = () => box().answerIn[1]((shown) => (shown === me ? null : shown));
  // Asking about a record shows what it is, and what is sent of it, before the first answer.
  const cardShown = createMemo(() => aiOn() && (answerShown() || (!anchoredAsk() && asking() && !!store().ai.thread.label)));
  // Words typed in its floating card, before the window got narrow.
  createEffect(() => {
    const id = cardShown() && boxThread()?.id;
    if (!id || !hasDraft(id)) return;
    const [words, setWords] = draftOf(id);
    box().text[1]((text) => addLine(text, words()));
    setWords("");
  });
  // Closes the conversation, so the next question starts another. A narrow
  // window's box always has a thread, so it gets a new one.
  const leaveAsk = () => {
    const thread = answerShown() ? boxThread() : undefined;
    // Closed before it's hidden: an effect below shows a conversation that is still open.
    if (thread && anchoredAsk()) props.store.ai.close(thread.id);
    hideAnswer();
    setAskMode(false);
    if (thread && !anchoredAsk()) props.store.ai.branch();
  };
  createEffect(() => props.store.ai.cardIn(me, anchoredAsk() ? null : cardShown()));
  onCleanup(() => props.store.ai.cardIn(me, false));
  const restoring = props.store.ai.cardWaiting;
  createEffect(() => {
    const { ai } = store();
    if (!ai.cardWaiting || anchoredAsk() || tray.closest(".workspace.narrow .leaf:not(.pane-on)")) return;
    box().answerIn[1](me);
    ai.cardWaiting = false;
  });
  // The box's conversation shows again after a reload or another screen.
  createEffect(() => {
    const { ai } = store();
    if (!anchoredAsk() || props.docked || !isToday() || !ai.boxId || box().answerIn[0]()) return;
    box().answerIn[1](me);
  });
  // It stays above the box as the window gets wide or narrow.
  createEffect(on(anchoredAsk, (wide) => {
    const { ai } = props.store;
    if (box().answerIn[0]() !== me) return;
    if (wide) ai.boxId = ai.active;
    else if (ai.boxId) { ai.active = ai.boxId; ai.boxId = undefined; }
    props.store.changed();
  }, { defer: true }));
  const [wasm, setWasm] = createSignal(wasmLoaded());
  if (!wasm()) void wasmReady.then(() => setWasm(true), () => {});
  // Extension readings whose keyword starts the box; only then does the
  // text go to the extension, for its preview.
  const named = createMemo(() => (answering() || hasPieces() || !draft().trim() ? [] : (store(), hostFor(props.store)?.readingsFor(draft()) ?? [])));
  const [previews] = createResource(() => (named().length ? { text: draft(), list: named() } : null), async ({ text, list }) => {
    const host = hostFor(props.store);
    return new Map(await Promise.all(list.map(async (r) => [readingId(r), await host?.previewReading(r, text) ?? null] as const)));
  });
  // The member's workflows, for a line that names one. Read when the box
  // takes focus or has words; a failed request keeps the last list.
  const [focused, setFocused] = createSignal(false);
  const [workflows, setWorkflows] = createSignal<{ account: string; list: Workflow[] } | null>(null);
  const account = createMemo(() => store().accountId ?? "");
  const wanted = createMemo(() => (aiOn() && !answering() && (focused() || !!draft().trim()) ? account() : null));
  createEffect(on(wanted, (account) => {
    if (account === null) return;
    const generation = props.store.generation;
    void props.store.api.workflows().then((list) => { if (!props.store.stale(generation)) setWorkflows({ account, list }); }, () => {});
  }));
  const ours = () => { const w = workflows(); return w?.account === account() ? w.list : null; };
  // As they were at the last keystroke, so an answer changes no pick.
  const typedWith = createMemo(on([draft, account], ours));
  const read = createMemo((): Readings | null => {
    if (answering() || !draft().trim()) return null;
    wasm();
    const extensions = named().map((r) => ({ id: readingId(r), label: r.name, preview: previews.latest?.get(readingId(r)) ?? null }));
    const r = composerReadings(props.store, draft(), { ai: aiOn() && !hasPieces(), day: isToday() ? null : props.date, extensions, workflows: typedWith() ?? ours() ?? [], workflowsLate: !typedWith(), asking: asking() });
    if (!hasPieces()) return r;
    const list = r.list.filter((x) => x.id === "journal" || (tasksFor(r, x.id) && filesInTasks()));
    return { ...r, list, fallback: list.some((x) => x.id === r.fallback) ? r.fallback : "journal" };
  });
  const reading = (): ReadingId => {
    const r = read();
    const p = picked();
    return r && p && r.list.some((x) => x.id === p) ? p : r?.fallback ?? "journal";
  };
  // Whether Enter asks the AI. In ask mode another reading can still be
  // picked for the words.
  const boxAsks = () => (draft().trim() ? reading() === "ask" : asking());
  const sentId = createUniqueId();
  // The buttons of the answer above the box send highlighted text too. The
  // line is said once, by the box when both would send.
  const sealedText = sealedNotes(props.store, () => (boxAsks() || (cardShown() && !!boxThread() && store().ai.sendsScreen(boxThread()!))) && !!screenContext(props.route?.() ?? "today").selection);
  const boxLine = () => !!sealedText() && boxAsks();
  let said = false;
  const shown = () => read()?.list.find((r) => r.id === reading()) ?? null;
  // A length for a new task, from the done tasks like it; set only when
  // the suggestion is tapped, and dropped when the box empties.
  const useLength = () => box().length[0]();
  const setUseLength = (minutes: number | null) => box().length[1](minutes);
  const lengthless = createMemo(() => {
    const r = read();
    const tasks = r ? tasksFor(r, reading())?.task?.tasks ?? [] : [];
    return tasks.length === 1 && !tasks[0].duration_minutes ? tasks[0].title : null;
  });
  // The box empties before its words are handed over, so the reading they
  // had is kept as it empties. A question's answer leaves the draft alone.
  let sending: { text: string; id: ReadingId; picked: ReadingId | null; read: Readings | null; length: number | null } | null = null;
  const change = (text: string) => {
    if (!text.trim()) boxEmptied(props.store);
    if (answering() || text.trim()) return;
    sending = { text: draft(), id: reading(), picked: picked(), read: read(), length: useLength() };
    setPicked(null);
    setUseLength(null);
  };
  // Tab and Shift+Tab step through the readings; past either end the key
  // moves focus as usual, so the box never holds the keyboard.
  const cycle = (back: boolean) => {
    const list = read()?.list ?? [];
    const next = list[list.findIndex((r) => r.id === reading()) + (back ? -1 : 1)];
    if (!next) return false;
    setPicked(next.id);
    return true;
  };
  // Focus moves within the Answer press, or a phone keeps its keyboard closed.
  // Under a card, the box turns by itself.
  createEffect(on(answering, (a) => { if (a && !a.calm && !props.bare) input?.focus(); }, { defer: true }));
  const landed = () => { const l = box().landed[0](); return l?.tray === me ? l.made : null; };
  // Named, only that record's line closes: an undo can end after a newer one came.
  const closeLanded = (made = landed()) => box().landed[1]((l) => (l?.tray === me && l.made === made ? null : l));
  // `to`: the draft the record was made from, read before any wait.
  const land = (to: TrayDraft, made: Landed) => {
    if (props.onMade) return props.onMade(made);
    const tray = trayFor(to, me);
    if (tray) to.landed[1]({ tray, made });
  };
  // The newest entry is at the bottom. One taller than the log shows from
  // its first line. After a reply, the end of the entry it is under shows.
  const toNewest = () => {
    if (!log) return;
    const replied = last()?.chip ? entryOf(last()) : undefined;
    const at = replied ? entries().findIndex((e) => e.message?.id === replied.id) : -1;
    const entry = [...log.querySelectorAll<HTMLElement>(".tray-entry")].at(at);
    const rect = entry?.getBoundingClientRect();
    const top = rect ? log.scrollTop + rect.top - log.getBoundingClientRect().top : Infinity;
    log.scrollTop = Math.min(log.scrollHeight, at < 0 ? top : top + Math.max(0, rect!.height - log.clientHeight));
  };
  // A memo, so other changes to the store leave the scroll where it is.
  const newest = createMemo(() => [props.date, entries().length, reply()?.status, reply()?.reply?.length, last()?.workflow?.state].join(" "));
  createEffect(on(newest, () => queueMicrotask(toNewest)));
  let tray!: HTMLElement;
  const watchHeight = hideCovered(() => tray);
  // Docked, the tray hands focus back to what had it before it opened.
  let before: Element | null = null;
  onMount(() => {
    if (props.docked) { before = document.activeElement; if (!restoring) input?.focus(); }
    if (isToday()) void props.store.captureChat.sweep();
  });
  // Messages a reload left unwritten, and entries held for filing; read once
  // the workspace's person is known, and again after each switch, which
  // clears them.
  const known = createMemo(() => (isToday() && store().me ? `${store().generation} ${store().keptKey("")}` : null));
  createEffect(on(known, (ready) => {
    if (ready == null) return;
    void props.store.captureChat.restore();
    void props.store.captureChat.restoreToFile();
    void props.store.captureChat.restoreEntries();
    void restoreReplies(props.store, () => !answering() && !draft().trim() && !hasPieces());
  }));
  onCleanup(() => {
    const now = document.activeElement;
    if (!(before instanceof HTMLElement) || !before.isConnected || tray.contains(before)) return;
    if (!now || now === document.body || tray.contains(now)) before.focus();
  });

  // Throws once the workspace the box was sent from is left: its words and
  // files must not reach another one. A send that fails puts them back in the
  // box they came from.
  function sameWorkspace() {
    const { generation } = props.store;
    return () => { if (props.store.stale(generation)) throw new Superseded(); };
  }
  // Starts the uploads and answers them with their links. `page`: "" for none.
  function upload(files: File[], page: string, replace: NoteEdit["replace"] = () => {}) {
    const links: string[] = [];
    const uploads = files.map((file) => props.store.attachments.add(file, { insert: (link) => links.push(link), replace }, page, { inTurn: true }));
    return { uploads, links };
  }
  async function writeTo(date: string, text: string, files: File[], addresses: SentAddress[]) {
    const same = sameWorkspace();
    let uploads: Upload[] = [];
    const ok = await attempt(async () => {
      const known = await props.store.dailyPageFor(date);
      same();
      const current = known.body == null ? await props.store.loadPage(known.id) : known;
      same();
      const body = current.body || "";
      const added = upload(files, current.id);
      uploads = added.uploads;
      const entry = [...added.links, ...addresses.map((a) => a.line), text].filter((line) => line.trim()).join("\n");
      await props.store.updatePage(current.id, { body: withJournalEntry(body, journalEntry(new Date(), entry, body, props.store.timezone, journalAuthor(props.store.me), date)) }, { base: body });
      if (addresses.length) void import("../saved").then((m) => m.saveWritten(props.store, addresses.map((a) => a.url), current.id)).catch(() => {});
    });
    if (!ok) props.store.attachments.stop(uploads);
    return ok;
  }
  // Enter: the words go where their reading says (plan U3), with the links and
  // the files that can go. A send that resolves false puts all back in the box.
  async function run(text: string): Promise<boolean> {
    const [waiting, setWaiting] = box().pieces;
    const [waitingLinks, setLinks] = box().links;
    const over = overLimit(waiting());
    const going = waiting().filter((p) => !over.has(p.id));
    const urls = waitingLinks();
    if (going.length) setWaiting((list) => list.filter((p) => !going.includes(p)));
    if (urls.length) setLinks([]);
    const ok = await runWith(text, going.map((p) => p.file), urls.map((l) => l.url));
    if (!ok && going.length) setWaiting((list) => [...going, ...list]);
    if (!ok && urls.length) setLinks((list) => [...urls, ...list]);
    return ok;
  }
  async function runWith(text: string, files: File[], urls: string[]): Promise<boolean> {
    const kept = sending?.text.trim() === text.trim() ? sending : null;
    sending = null;
    const id = kept?.id ?? "journal";
    const r = kept?.read;
    const { date } = props;
    const today = isToday();
    const addresses: SentAddress[] = [];
    if (urls.length) {
      const same = sameWorkspace();
      const known = await attempt(async () => {
        const { addressLine } = await import("../saved_address");
        same();
        for (const url of urls) addresses.push({ url, line: addressLine(url) });
      });
      if (!known) return false;
    }
    const tasks = r && tasksFor(r, id);
    if (tasks?.task) return makeTasks(tasks, kept?.length ?? null, files, addresses.map((a) => a.line));
    if (id === "event" && r?.events.length) return makeEvents(r);
    if (id === "ask") {
      const from = box();
      const sent = await ask(text);
      if (!sent && kept?.picked && !from.text[0]().trim()) from.picked[1](kept.picked);
      return sent;
    }
    // The form opens filled in a tab of its own, as from "Automate…";
    // nothing is saved until the person saves it.
    if (id === "workflow" && r?.workflow) { (props.nav.open ?? props.nav.go)(workflowDraftQuery(r.workflow)); return true; }
    const start = r?.run.find((w) => id === `run:${w.id}`);
    if (start) {
      const written = r!.runMore && !today ? writeTo(date, text, [], []) : true;
      // An empty prompt keeps the AI from reading the line as well.
      if (r!.runMore && today) void props.store.captureChat.send(text, { prompt: "" });
      void props.store.captureChat.startWorkflow(start, !today);
      return written;
    }
    if (id.startsWith("ext:")) return runReading(id, text);
    // A new entry takes the place of the last record's line.
    closeLanded();
    if (!today) {
      const written = writeTo(date, text, files, addresses);
      props.onSent?.(written);
      return written;
    }
    const chat = props.store.captureChat;
    const sent = files.length || addresses.length ? chat.sendFiles(files, text, addresses) : chat.send(text);
    props.onSent?.(sent);
    return true;
  }
  async function runReading(id: ReadingId, text: string) {
    const host = hostFor(props.store);
    const reading = host?.readingsFor(text).find((r) => readingId(r) === id);
    if (!host || !reading) return false;
    return attempt(() => host.runReading(reading, text));
  }
  async function makeTasks(r: Parameters<typeof readTasks>[1], length: number | null, files: File[], addresses: string[]) {
    const to = box();
    const same = sameWorkspace();
    const ids: string[] = [];
    const ok = await attempt(async () => {
      const tasks = readTasks(props.store, r, isToday() ? null : props.date);
      for (const f of tasks) {
        ids.push((await props.store.createTask({ ...taskAttrs(f), ...(length && tasks.length === 1 && !f.duration_minutes && { duration_minutes: length }) })).id);
        same();
      }
    });
    if (!ok) return false;
    let added: ReturnType<typeof addedTasks> | undefined;
    // The app's own change to the notes doesn't count as an edit.
    const { uploads, links } = upload(files, "", (link, next) => {
      const kept = added?.made.filter((m) => !m.edited()) ?? [];
      changeTaskNotes(props.store, ids, (notes) => replaceLink(notes, link, next));
      for (const m of kept) m.edited = taskEditedSince(props.store, m.id);
    });
    const lines = [...links, ...addresses];
    if (lines.length) changeTaskNotes(props.store, ids, (notes) => [notes, ...lines].filter(Boolean).join("\n"));
    const { text, undo: undoAdd, redo } = (added = addedTasks(props.store, ids));
    const undo = silentUndo(text, async () => {
      const undone = await undoAdd();
      // A task that stays keeps its files.
      if (!undone.kept) props.store.attachments.stop(uploads);
      return undone;
      // Undo gave up files on their way, so a task with some isn't made again.
    }, uploads.length ? undefined : redo);
    land(to, { kind: "task", ids, undo });
    return true;
  }
  // The words of an event of several that can't be saved go back in the box,
  // and the others stay.
  async function makeEvents(r: Readings) {
    const to = box();
    const added: { id: string; attrs: Partial<CalendarEvent> }[] = [];
    const failed: { title: string; part: string; error: unknown }[] = [];
    r.events.forEach((e, i) => {
      const attrs = eventAttrs(props.store, e);
      try { added.push({ id: props.store.createEvent(attrs), attrs }); } catch (error) { failed.push({ title: e.title, part: r.eventParts[i], error }); }
    });
    if (!added.length) return attempt(() => { throw failed[0].error; });
    if (failed.length) {
      notice({ kind: "failed", text: `Couldn't add ${failed.map((f) => f.title).join(", ")}. ${errorText(failed[0].error)}` });
      to.text[1]((text) => failed.reduce((all, f) => addLine(all, f.part), text));
    }
    const steps = added.map(({ id, attrs }) => addedEvent(props.store, id, attrs));
    const text = (n: number) => (n === 1 ? `Added event ${added[0].attrs.title}` : `Added ${n} events`);
    const { undo, redo } = added.length === 1 ? steps[0] : together(steps, (n) => (n === 1 ? "Added 1 event" : text(n)), "event");
    const undone = silentUndo(text(added.length), async () => {
      const answer = await undo();
      to.landed[1]((l) => (l?.made === made ? null : l));
      return answer;
    }, redo);
    const made: Landed = added.length === 1 ? { kind: "event", ...added[0], undo: undone } : { kind: "events", count: added.length, undo: undone };
    land(to, made);
    return true;
  }
  // Asked in the conversation above the box, with what was selected on the
  // screen before the box took focus.
  async function ask(text: string) {
    const from = box();
    const line = said;
    const context = { ...screenContext(props.route?.() ?? "today"), search_first: true, ...(await foundNotes(props.store, text)) };
    const { ai } = props.store;
    if (anchoredAsk() && !boxThread()) ai.boxId = ai.branch({ route: props.route?.() ?? "today" }).id;
    const thread = boxThread()!;
    const sent = await ai.ask(text, context, thread.id, undefined, line);
    // Ask mode holds while the answer shows, so the next words reply to it.
    // The answer takes the place of a saved record's line.
    if (sent || ai.find(thread.id)?.error) {
      from.landed[1](null);
      from.answerIn[1](trayFor(from, me));
    }
    return sent;
  }
  // The last press on each box, until the note has it or refused it. The note is
  // kept as it was at the press, as lines can come or go above while it waits.
  const [presses, setPresses] = createSignal<Press[]>([]);
  const pressed = createMemo(() => {
    const now = presses().length ? page() : null;
    return new Map(presses().flatMap((p) => {
      const line = now && props.store.serverId(p.id) === props.store.serverId(now.id) ? lineNow(p.body, now.body ?? "", p.line) : null;
      return line == null ? [] : [[line, p] as const];
    }));
  });
  const press = async (line: number, done: boolean) => {
    const { id, body } = page()!;
    const before = pressed().get(line);
    const box = before?.box ?? Symbol();
    setPresses([...presses().filter((p) => p !== before), { box, id, body: body ?? "", line, done, same: sameWorkspace() }]);
    if (before) return;
    const latest = () => presses().find((p) => p.box === box)!;
    for (let ran: Press | undefined; ran !== latest();) {
      const now = ran = latest();
      await attempt(async () => {
        const { tickLine } = await import("../tray_tick");
        await tickLine(props.store, now, now.same);
      });
    }
    setPresses(presses().filter((p) => p.box !== box));
  };
  // Null while the note can't be changed.
  const tick = createMemo((): Tick | null => (!page() || (store(), props.store.writeBlockedNow("pages")) ? null : { press: (line, done) => void press(line, done), pressed: (line) => pressed().get(line)?.done }));
  const openNote = () => attempt(async () => {
    props.nav.page((isToday() ? await props.store.dailyPage() : await props.store.dailyPageFor(props.date)).id);
    if (props.sheet) props.onClose?.();
  });
  const narrow = useMedia(NARROW);
  // The desktop launcher's window is narrow as well, but is no phone.
  const phone = () => (props.docked ? !!props.sheet : narrow());
  createEffect(() => {
    if (!props.sheet) return;
    setSheetOpen(true);
    onCleanup(() => setSheetOpen(false));
  });

  return (
    <section class="today-tray" ref={(el) => { tray = el; watchHeight(el); }} classList={{ docked: props.docked }} hidden={props.hidden || (!props.docked && !isToday() && sheetOpen())} aria-label={heading()} data-bottom-chrome={props.docked ? undefined : ""} data-ai-ui={props.docked ? "" : undefined} data-today={isToday() ? "" : undefined} data-bare={props.bare ? "" : undefined} data-open-layer={props.sheet ? "" : undefined}
      // A press that takes the focus from the box brings the bottom bar back
      // while the keyboard is up, and the button moves away before the click.
      onMouseDown={(e) => { if (phone() && (e.target as Element).closest("button, a")) e.preventDefault(); }}
      onKeyDown={(e) => { if (props.docked && e.key === "Escape" && !e.defaultPrevented) props.onClose?.(); }}>
      <h2 class="tray-head">
        {heading()}
        <span class="tray-head-actions">
          <IconButton label={openLabel()} size="sm" onClick={() => void openNote()}><ArrowRight size={16} aria-hidden="true" /></IconButton>
          <Show when={props.docked}><IconButton label="Close" size="sm" onClick={() => props.onClose?.()}><X size={16} /></IconButton></Show>
        </span>
      </h2>
      <div class="tray-log" ref={(el) => { log = el; keepEnd(el); watchHeight(el); wholeLines(el); }} aria-live="polite">
        {/* Index keeps an opened entry open while the note changes around it. */}
        <Index each={entries()}>{(e) => (
          <Show when={e().message && replyOf(e().message)}
            fallback={<Entry store={props.store} nav={props.nav} anchor={e().anchor} written={e().written} line={e().line} tick={tick()} pageId={props.offset < 0 ? page()?.id : undefined} text={e().text} message={e().message} tasks={tasksByAnchor().get(e().anchor)} asTask={asTask(e().anchor)} day={props.date} focusBox={() => input?.focus()} />}>
            {(run) => {
              // Index can give this row a message with no reply before Show
              // removes it, so what is drawn until then is the last reply.
              const had = createMemo((was: { message: CaptureMessage; run: AiRun }) => {
                const message = e().message, now = replyOf(message);
                return message && now && (message !== was.message || now !== was.run) ? { message, run: now } : was;
              }, { message: e().message!, run: run() });
              const f = fold(() => had().message, () => had().run);
              return (
                <Entry store={props.store} nav={props.nav} anchor={e().anchor} written={e().written} line={e().line} tick={tick()} pageId={props.offset < 0 ? page()?.id : undefined} text={e().text} message={e().message} tasks={tasksByAnchor().get(e().anchor)} asTask={asTask(e().anchor)} day={props.date} focusBox={() => input?.focus()} fold={f}>
                  <Show when={f.open() && !f.done()}>
                    <div class="tray-reply">
                      {replyFor(() => had().message, () => had().run, lineSays)}
                      {repliesFor(() => repliesTo(had().message), (_, b) => lineSays(b))}
                      <Show when={f.reply()}>{(reply) => <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => reply()()}>Reply</Button>}</Show>
                    </div>
                  </Show>
                </Entry>
              );
            }}
          </Show>
        )}</Index>
        {/* A reply to a button press has no entry of its own. */}
        <Show when={last()?.chip && !entryOf(last()) && reply()}>{(run) => <div class="tray-entry"><div class="tray-reply">{replyFor(() => last()!, run)}</div></div>}</Show>
        <Index each={requested()}>{(m) => <Show when={m().workflow}>{(asked) => <Suspense><WorkflowLine store={props.store} nav={props.nav} id={m().id} asked={asked()} /></Suspense>}</Show>}</Index>
      </div>
      <Show when={!phone() && linesOutsideJournal(page()?.body || "")}>{(n) => (
        <Button variant="link" size="sm" class="tray-more h-auto p-0" onClick={() => void openNote()}>{n()} more {n() === 1 ? "line" : "lines"} in the note</Button>
      )}</Show>
      {props.children}
      <Show when={isToday()}><CaptureConsent store={props.store} focusBox={() => input?.focus()} /><LinksConsent store={props.store} focusBox={() => input?.focus()} /></Show>
      <Show when={!archived()} fallback={<p class="tray-archived muted">This note is archived.</p>}>
        <Show when={cardShown()}>
          <AnswerCard store={props.store} nav={props.nav} route={props.route ?? (() => "today")} thread={boxThread() ?? props.store.ai.thread} onNew={() => { hideAnswer(); setAskMode(true); }} onClose={leaveAsk} onOpen={(id) => { hideAnswer(); setAskMode(false); props.nav.aiThread?.(id); }} focusBox={() => input?.focus()} line={!!sealedText() && !boxAsks()} said={!!sealedText()} typed={!!draft().trim()} />
        </Show>
        <TextSent id={sentId} shown={boxLine()} />
        {/* Its own Suspense, or the screen and the box's focus go while the line's code loads. */}
        <Suspense><Show when={landed()}>{(made) => <LandedLine store={props.store} nav={props.nav} landed={made()} onClose={closeLanded} focusBox={() => input.focus()} ref={watchHeight} />}</Show></Suspense>
        <Composer describedby={sentId} voice={personKey(store()) ?? ""} placeholder={answering()?.placeholder ?? (asking() ? askPlaceholder() : placeholder())} label={answering()?.label ?? (isToday() ? "Write to today's note" : `Write to ${heading().toLowerCase()}`)}
          ref={(el) => { input = el; watchHeight(el); el.dataset.untyped = ""; el.addEventListener("input", () => { delete el.dataset.untyped; }); el.addEventListener("focus", () => setFocused(true)); el.addEventListener("blur", () => setFocused(false)); }}
          onStart={() => { said = boxLine(); }} onSend={(text) => { input.dataset.untyped = ""; return answering()?.send(text) ?? run(text); }} text={answering() ? answering()!.text : box().text} onChange={change} onTab={cycle}
          reading={<Show when={read()}>{(r) => (
            <div class="tray-reading" ref={(el) => { keepHeight(el, picked); watchHeight(el); }}>
              <div class="composer-chips">
                <ReadingChips readings={r().list} value={reading()} onChange={setPicked} onRun={() => input.form?.requestSubmit()} />
                <Show when={lengthless()}>{(title) => (
                  <TrayLength store={props.store} title={title()} value={useLength()} onPick={(m) => { setUseLength(m); input.focus(); }} />
                )}</Show>
              </div>
              <Show when={shown()?.preview}>{(p) => (
                <p class="tray-preview" aria-live="polite"><strong>{p().head}</strong><Show when={p().parts.length}><Facts of={p().parts} /></Show><For each={p().lines}>{(line) => <span>{line}</span>}</For></p>
              )}</Show>
            </div>
          )}</Show>}
          onEscape={props.bare ? () => tray.closest(".today-timeline")?.querySelector<HTMLElement>(".needs-open [data-need]")?.focus() : landed() ? () => closeLanded() : answering()?.cancel ?? (asking() || answerShown() ? leaveAsk : undefined)}
          pieces={pieces()} onAdd={answering() ? undefined : addPieces} onRemove={removePiece}
          links={links()} onLink={answering() ? undefined : addLink} savedOn={(url) => import("../saved").then((m) => m.savedBefore(props.store, url))}
          context={(answering()?.error?.() || (!props.bare && answering()?.note)) && <p>{!props.bare && answering()?.note}<Show when={answering()?.error?.()}>{(error) => <span class="tray-unsent" role="alert">{error()}</span>}</Show></p>}
          tools={<>
            <Show when={!props.bare && answering()}>{(to) => (
              <Chip size="md" class={to().calm ? "tray-to short" : "tray-to"} title={to().question} removable removeLabel={to().stop ?? "Stop answering"} onRemove={() => { to().cancel(); input.focus(); }}>{to().question}</Chip>
            )}</Show>
            <Show when={!answering()}><Suspense fallback={<IconButton label="Attach" class="composer-tool" disabled><Plus size={16} aria-hidden="true" /></IconButton>}>
              <FileTools box={box()} focusBox={() => input.focus()} />
            </Suspense></Show>
            {/* The ask entry, in place of the round button that floated over the box. */}
            <Show when={aiOn() && !answering() && !hasPieces()}>
              <IconButton label="Ask AI" title={withKeys("Ask AI", "ask")} class="composer-tool" pressed={asking()} onClick={() => { if (asking()) leaveAsk(); else setAskMode(true); input.focus(); }}><MessageSquare size={16} aria-hidden="true" /></IconButton>
            </Show>
          </>} />
      </Show>
    </section>
  );
}

function folderTrail(store: Store, page: Page) {
  const names: string[] = [];
  for (let p = page.parent_id ? store.pages.get(page.parent_id) : undefined; p && names.length < 8; p = p.parent_id ? store.pages.get(p.parent_id) : undefined) names.unshift(p.title || "Untitled");
  return names;
}

const lookup = <T,>(store: Store, map: Map<string, T>, id: string | null) => (id ? map.get(store.serverId(id)) ?? map.get(id) : undefined);

// Where the AI filed an entry.
function filedWords(store: Store, f: Filed) {
  const where = () => {
    if (f.task) {
      const task = lookup(store, store.tasks, f.task.id);
      const project = task?.project_id ? store.projects.get(task.project_id) : undefined;
      return `Task in ${project?.name ?? "a project"}${task?.due_on ? `, due ${fmtDay(task.due_on, store.today?.date)}` : ""}`;
    }
    if (f.recipe) return "Filed to Recipes";
    const p = lookup(store, store.pages, f.pageId);
    if (!p) return "Filed";
    const trail = folderTrail(store, p);
    // A new note is named by its folder, a note added to by its own title.
    return `Filed to ${(f.appended != null || !trail.length ? [...trail, noteTitle(p)] : trail).join(" / ")}`;
  };
  return `${where()}${f.guess ? ", a guess" : ""}`;
}

// Moves what was filed on a guess to another folder.
function MoveFiled(props: { store: Store; nav: Pick<Nav, "page">; id: string; filed: Filed }) {
  const places = () => moveDestinations(props.store, props.filed.appended == null ? lookup(props.store, props.store.pages, props.filed.pageId) ?? null : null);
  return (
    <DropdownMenu>
      <DropdownMenuTrigger as={Button} variant="link" tone="quiet" size="sm" class="h-auto p-0">Move</DropdownMenuTrigger>
      <DropdownMenuContent>
        <For each={places()}>{(d) => (
          <DropdownMenuItem onSelect={() => attempt(() => props.store.captureChat.moveFiled(props.id, d.id, (id, parent) => movePage(props.store, id, parent), (id) => props.nav.page(id)))}>{d.label}</DropdownMenuItem>
        )}</For>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// The note keeps the words as typed; the tray leaves out a leading bullet,
// draws a checkbox line as a note does and shows a link as its words.
const BULLET = /^[-*+]\s+(?!\[[ xX]\](?:\s|$))/;
// Not code that ends on its own line, such as ```ls```.
const FENCE = /^ {0,3}(`{3,}(?!.*`)|~{3,})/;
const BOX_LINE = /^\s*(?:[-*+]|\d+[.)])\s+\[([ xX])\](?:\s+(.*?))?\r?$/;
// A press on the box on line `line` of the note, which read `body`.
interface Press { box: symbol; id: string; body: string; line: number; done: boolean; same: () => void }
// Ticks, or clears, the box on a line of the note. `pressed`: what a press that
// still waits leaves it as.
interface Tick { press: (line: number, done: boolean) => void; pressed: (line: number) => boolean | undefined }
// Opens the note at a line of an entry, by its words: the first line has none,
// as the entry's time finds it.
type OpenLine = (words?: string) => void;
// `line`: the note's line that the words start on, for an entry in the note.
function Said(props: { words: string; line: number | undefined; tick: Tick | null; open: OpenLine | undefined }) {
  // Runs of text lines, and between them each box: its line, mark and words.
  const parts = createMemo(() => {
    const parts: { text: string[]; at: number; done: boolean }[] = [{ text: [], at: 0, done: false }];
    let fence = "";
    for (const [at, line] of props.words.replace(BULLET, "").split("\n").entries()) {
      const [, mark] = FENCE.exec(line) ?? [];
      if (mark && (!fence || (mark.startsWith(fence) && line.trim() === mark))) fence = fence ? "" : mark;
      const box = fence ? null : BOX_LINE.exec(line);
      if (box) parts.push({ text: [box[2] ?? ""], at, done: box[1] !== " " }, { text: [], at, done: false });
      else parts[parts.length - 1].text.push(line);
    }
    return parts;
  });
  // Index keeps each box, and its focus, while the note changes.
  return <Index each={parts()}>{(part, i) => {
    const words = createMemo(() => shownWords(part().text.join("\n")));
    if (i % 2) {
      const line = () => props.line! + part().at;
      const tick = () => (props.line == null ? null : props.tick);
      return (
        <label class="tray-box">
          <input type="checkbox" aria-label={words().some(Boolean) ? undefined : "Done"} disabled={!tick()} checked={tick()?.pressed(line()) ?? part().done} onChange={(e) => tick()!.press(line(), e.currentTarget.checked)} /><Words parts={words()} />
        </label>
      );
    }
    return <Words parts={words()} open={props.open} first={!i} />;
  }}</Index>;
}

// `parts`: as shownWords gives them. A text drawn again would move what is
// beside it, so each is one node.
function Words(props: { parts: string[]; open?: OpenLine | undefined; first?: boolean }) {
  return <Index each={props.parts.filter((_, i) => i % 3 !== 1)}>{(part, i) => {
    if (i % 2) return <Picture url={part()} alt={props.parts[(i - 1) / 2 * 3 + 1] ?? ""} />;
    if (props.open) return <Index each={part().split("\n")}>{(line, n) => {
      const open = () => props.open?.(props.first && !i && !n ? undefined : line());
      return <>{n ? "\n" : ""}<Show when={line().trim()} fallback={line()}><span role="link" tabindex="0" class="tray-line" onClick={open} onKeyDown={(e) => { if (e.key === "Enter" && !e.repeat) open(); }}>{line()}</span></Show></>;
    }}</Index>;
    const text = document.createTextNode("");
    createRenderEffect(() => { text.data = part(); });
    return text;
  }}</Index>;
}

function Picture(props: { url: string; alt: string }) {
  const [broken, setBroken] = createSignal<string>();
  const open = (e: MouseEvent) => { e.preventDefault(); void attempt(() => openExternal(props.url)); };
  return (
    <a class={broken() === props.url ? "link" : "tray-picture"} href={props.url} target="_blank" rel="noopener noreferrer" onClick={open}>
      <Show when={broken() !== props.url} fallback="Picture">
        <img src={props.url} alt={props.alt || "Picture"} referrerpolicy="no-referrer" onError={() => setBroken(props.url)} />
      </Show>
    </a>
  );
}

// `step` is what a running reply shows in place of `text`. The log is a live
// region, so a screen reader gets the text, which stays the same.
type Summary = { text: string; step?: string; error?: boolean };

// The open tasks that covered what the messages of `runs` asked for.
const coveredIn = (runs: AiRun[]) => {
  const tasks = runs.flatMap((r) => r.blocks ?? []).flatMap((b) => (b.type === "covered" ? b.tasks : []));
  return tasks.filter((t, i) => tasks.findIndex((o) => o.id === t.id) === i)
    .map((t) => ({ ...t, left_out: [...new Set(tasks.flatMap((o) => (o.id === t.id && o.left_out) || []))].join(", ") }));
};

// Whether an entry's reply shows under it, and what the entry's line says of it.
export interface Fold {
  open: () => boolean;
  // To the card in Needs you that shows its question in its place.
  lead: () => (() => void) | undefined;
  toggle: () => void;
  summary: () => Summary;
  covered: () => CoveredBlock["tasks"];
  // The ids of the tasks its changes made.
  made: () => (string | undefined)[];
  // `each`: the opened reply has an Undo at each change. `n`: how many it takes back.
  undo: () => { run: () => Promise<void>; each: boolean; n: number } | null;
  // The entry's changes once all are done, for its line, and what is under it.
  done: () => AiAction[] | null;
  runs: () => AiRun[];
  replied: () => boolean;
  talk: (skip: (run: AiRun, block: AiBlock) => boolean) => JSX.Element;
  reply: () => (() => void) | undefined;
}

// Making a task of an entry. `claimed`: one is made or proposed already.
interface LineTask {
  make: (line: () => Omit<NoteLine, "pageId" | "anchor">) => Promise<boolean>;
  undo: (() => Promise<boolean>) | undefined;
  claimed: boolean;
  openLabel: () => string;
  openNote: () => void;
}

// One journal entry, its words in full. One line says what became of it, opens
// its reply, and has one Undo for all that it names.
function Entry(props: { store: Store; nav: Pick<Nav, "go" | "page" | "task">; anchor: string; written?: string | undefined; line: number | undefined; tick: Tick | null; pageId: string | undefined; text: string; message?: CaptureMessage | undefined; tasks?: Task[] | undefined; asTask: LineTask; day: string; focusBox: () => void; fold?: Fold; children?: JSX.Element }) {
  const store = useStore(props.store);
  const tip = createHoverPopover();
  let check!: HTMLButtonElement;
  const tipFocused = () => !!document.activeElement?.closest(".tray-tip");
  const noHover = useMedia("(hover: none)");
  const m = () => props.message;
  // On a past day a press on a line opens the note there: `pageId` is that note.
  const openLine: OpenLine = (words) => void import("../journal_link").then((l) => {
    const id = props.pageId!, to = () => props.nav.page(id);
    if (words == null) l.openJournalEntry(to, id, props.anchor);
    else l.openNoteLine(to, id, words);
  });
  // What Undo takes back, each in words and with its own way back.
  const done = createMemo(() => {
    const now = m(), chat = store().captureChat, openNote = (id: string) => props.nav.page(id);
    const parts: { text: string; undo: () => Promise<void> }[] = [];
    if (now?.linked) parts.push({ text: `Linked to ${now.linked.names.join(", ")}`, undo: () => chat.unlink(now.id, openNote) });
    if (now?.saved) parts.push({ text: `Filed to ${now.saved.names.join(", ")}`, undo: () => chat.unsave(now.id) });
    if (now?.filed) parts.push({ text: filedWords(store(), now.filed), undo: () => chat.unfileMessage(now.id, openNote) });
    return parts;
  });
  const says = () => {
    const texts = [props.fold?.summary().text, ...done().map((p) => p.text)].filter(Boolean) as string[];
    return texts.map((t, i) => (i ? t[0]!.toLowerCase() : t[0]!.toUpperCase()) + t.slice(1)).join(", ") || "Reply";
  };
  const undoes = () => {
    const parts = done().map((p) => p.undo), changes = props.fold?.undo();
    return changes && (parts.length || !changes.each) ? [...parts, changes.run] : parts;
  };
  const takeBack = async () => { for (const back of undoes()) await attempt(back); };
  // The button goes with its line, so the focus goes to the box, except on
  // touch, where that opens the keyboard.
  const undo = async () => {
    await takeBack();
    if (!undoes().length && !noHover()) props.focusBox();
  };
  const covered = () => { const run = m()?.run; return props.fold?.covered() ?? (run ? coveredIn([run]) : []); };
  // The tasks that the line's own changes made are counted there.
  const others = () => {
    const mine = new Set(props.fold?.made());
    return props.tasks?.filter((t) => !mine.has(t.id)) ?? [];
  };
  // A task made without the entry's stamp counts only on the message.
  const made = () => Math.max(m()?.tasks ?? 0, others().length);
  const madeLabel = () => (made() === 1 ? "Task added" : `${made()} tasks added`);
  // A message kept from an earlier day goes to that day's note.
  const earlier = () => { const day = m()?.day; return day && day !== store().today?.date ? day : null; };
  const dated = () => props.written ?? earlier();
  const notIn = () => `Not in ${earlier() ? `the note for ${fmtDate(localDay(earlier()!))}` : "today's note"}`;
  // One sent during a meeting goes to the meeting's note.
  const writtenTo = () => {
    const page = m()?.pageId;
    const meeting = page && page === m()?.meeting ? store().pages.get(page) : undefined;
    return meeting ? `In ${meeting.title || "Untitled"}` : "In today's note";
  };
  const savedLine = () => <>
    {writtenTo()}
    <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.undo(m()!.id, (id) => props.nav.page(id))}>Undo</Button>
  </>;
  const parts = createMemo(() => {
    const { attachments } = store();
    // One that the server doesn't have still reads as a file when it is embedded
    // and has an extension, or is named as a video, a sound or a PDF, unless a
    // note has the name.
    const missing = (name: string, embed: boolean) => attachments.loaded && !store().linkTarget(name)
      && (embed ? /\.[a-z][a-z0-9]{0,4}$/i.test(name) : kindOf("", name) !== "file" || /\.pdf$/i.test(name));
    return splitFiles(props.text, (name, embed) => !!(attachments.uploading(name) || attachments.find(name)) || missing(name, embed));
  });
  // A task's words are not end-to-end encrypted, so where notes are, an entry
  // with files or a web page's link can't become one.
  const linked = () => parts().files.length > 0 || LINK_LINE.test(props.text.split("\n", 1)[0]!);
  // The AI may still make one of it.
  const waits = () => { const now = m(); return !!now && (now.run ? now.run.status === "running" : !now.plain && !now.error && now.prompt !== ""); };
  const free = () => props.line != null && !!parts().words && !props.asTask.claimed && !made() && !covered().length && !waits()
    && !props.text.includes("](aquamarine:aquamarine/task-") && !props.fold?.made().some((id) => id && store().knownTask(id));
  const [sealed] = createResource(() => free() && linked() && `workspace ${store().accountId}`, () => notesSealed(props.store));
  const canBeTask = () => free() && (!linked() || (sealed.state === "ready" && !sealed()));
  let entry!: HTMLDivElement;
  // The pressed button goes, so the focus goes to the one that takes it back.
  const thenFocus = async (run: Promise<unknown>, button: string) => {
    const had = entry.contains(document.activeElement);
    await run;
    // The log scrolls in its own box, and the entry has a line more now.
    requestAnimationFrame(() => entry.scrollIntoView?.({ block: "nearest" }));
    if (had) entry.querySelector<HTMLElement>(button)?.focus();
  };
  const makeTask = () => void thenFocus(props.asTask.make(() => ({ text: props.text, files: parts().files.length, day: props.written ?? props.day, message: m() })), "[data-task-undo]");
  const quiet = (label: string, run: () => unknown) => <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => void run()}>{label}</Button>;
  // `opens`: the button that opens the reply, which says it all, in place of plain words.
  const before = () => <>
    <Show when={made()}>
      <Show when={others().length === 1 && made() === 1} fallback={<span>{madeLabel()}</span>}>{quiet(madeLabel(), () => props.nav.task(others()[0].id))}</Show>
      <Show when={props.asTask.undo && others().length}><Button variant="link" size="sm" class="h-auto p-0" data-task-undo onClick={() => void thenFocus(props.asTask.undo!(), ".tray-make")}>Undo</Button></Show>
    </Show>
    <Show when={covered().length}><CoveredLine store={props.store} nav={props.nav} tasks={covered()} /></Show>
  </>;
  const line = (opens?: JSX.Element) => <>
    {before()}
    <Show when={opens} fallback={<Show when={done().length}>
      <span class="tray-filed"><span class="tray-filed-where" title={says()}>{says()}</span>{back()}</span>
    </Show>}>{opens}{back()}</Show>
  </>;
  const move = () => <Show when={m()?.filed}>{(f) => <Show when={f().guess && !f().task && !f().recipe}><MoveFiled store={props.store} nav={props.nav} id={m()!.id} filed={f()} /></Show>}</Show>;
  const back = () => <>
    {move()}
    <Show when={undoes().length}>{quiet("Undo", undo)}</Show>
  </>;
  const files = () => <Show when={parts().files.length}><EntryFiles store={props.store} nav={props.nav} names={parts().files} /></Show>;
  return (
    <div class="tray-entry" data-ref-label={linkWords(parts().words)} ref={(el) => {
      entry = el;
      ownMenu(el, () => (canBeTask() ? [{ label: "Make it a task", glyph: CircleCheck, run: makeTask }, { label: props.asTask.openLabel(), glyph: ArrowRight, run: props.asTask.openNote }] : []));
    }} classList={{ failed: !!m()?.failed, waiting: m()?.workflow?.state === "ask", earlier: !!dated() }}>
      <time>{dated() ? `${fmtDate(localDay(dated()!))}, ` : ""}{fmtTimeOfDay(props.anchor, store().timeFormat)}</time>
      <Show when={parts().words} fallback={files()}>{(words) => <p class="tray-said"><Said words={words()} line={props.line == null ? undefined : props.line + parts().files.length} tick={props.tick} open={props.pageId && props.line != null ? openLine : undefined} /></p>}</Show>
      <span class="tray-meta">
        <Show when={!props.fold}>{line()}</Show>
        <Show when={canBeTask()}>
          <IconButton label="Make it a task" class="tray-make" onClick={makeTask}><CircleCheck size={16} aria-hidden="true" /></IconButton>
        </Show>
        <Show when={m()?.failed}>{(failed) => <>
          <span class={waitsForServer(m()!) ? undefined : "error"}>{notIn()}: {failed()}</span>
          <Show when={m()!.unkept}><span class="error">Not kept on this device: too many newer messages.</span></Show>
          <Button variant="link" size="sm" class="h-auto p-0" disabled={m()!.retrying} onClick={() => props.store.captureChat.retry(m()!.id)}>Try again</Button>
          <Button variant="link" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.discard(m()!.id)}>Discard</Button>
        </>}</Show>
        <Show when={m()?.error}>{(error) => <span class="error">{error()}</span>}</Show>
        <Show when={m()?.leftOut}>
          <span>{notIn()}</span>
          <Button variant="link" tone="quiet" size="sm" class="h-auto p-0" onClick={() => props.store.captureChat.keep(m()!.id)}>Keep it there</Button>
        </Show>
        <Show when={m()?.written && !m()?.filed}>
          {/* Without hover it is a line of its own, except under an entry with
              an AI line or with an Undo of its own, so two Undos don't stack. */}
          <Show when={noHover() && !props.fold && !done().length} fallback={
            <Popover {...tip.root} placement="top-end">
              <PopoverTrigger as="button" ref={check} class="tray-check" aria-label={writtenTo()} {...tip.trigger}><Check size={16} aria-hidden="true" /></PopoverTrigger>
              {/* A press keeps the focus in the write box, whose rows would
                  otherwise close and move Undo from under the pointer. In a
                  short tile the entries hide as the tip closes, so Escape
                  focuses the check while it still shows. */}
              <PopoverContent class="tray-tip w-auto px-3 py-1.5" aria-label={writtenTo()} arrowKeys {...tip.content}
                onMouseDown={(e: MouseEvent) => e.preventDefault()} onEscapeKeyDown={() => { if (tipFocused()) check.focus(); }}>{savedLine()}</PopoverContent>
            </Popover>
          }>
            <span class="tray-saved">{savedLine()}</span>
          </Show>
        </Show>
      </span>
      <Show when={parts().words}>{files()}</Show>
      <Show when={m()?.workflow}>{(asked) => <Suspense><WorkflowLine store={props.store} nav={props.nav} id={m()!.id} asked={asked()} /></Suspense>}</Show>
      <Show when={props.fold}>{(f) => <Show when={f().done()} fallback={
        <p class="tray-ai">{line(<>
          <button type="button" class="tray-ai-toggle" classList={{ error: !!f().summary().error }} aria-expanded={f().lead() ? undefined : f().open()} onClick={(e) => {
            const lead = f().lead();
            if (lead) return lead();
            f().toggle();
            // The log scrolls in its own box; an opened reply below its edge comes into view.
            const entry = e.currentTarget.closest(".tray-entry");
            if (f().open()) requestAnimationFrame(() => entry?.scrollIntoView?.({ block: "nearest" }));
          }}>
            <span class="sr-only">Reply to {fmtTimeOfDay(props.anchor, store().timeFormat)}: </span>
            <Show when={f().summary().step} fallback={<span class="tray-ai-step" title={says()}>{says()}</span>}>{(step) => (
              <><span class="sr-only">{f().summary().text}</span><span class="tray-ai-step" aria-hidden="true" title={step()}>{step()}</span></>
            )}</Show>
            <Show when={!f().lead()} fallback={<ArrowRight size={16} aria-hidden="true" />}><ChevronDown size={12} aria-hidden="true" /></Show>
          </button>
        </>)}</p>
      }>{(changes) => (
        // Its own Suspense, or the screen and the box's focus go while the line's code loads.
        <Suspense fallback={<p class="tray-ai">{says()}</p>}>
          <EntryLine store={props.store} nav={props.nav} at={fmtTimeOfDay(props.anchor, store().timeFormat)} fold={f()} actions={changes()} said={props.text}
            before={before()} also={done().map((p) => p.text)} move={move()} undo={undoes().length ? takeBack : undefined} focusBox={() => noHover() || props.focusBox()} />
        </Suspense>
      )}</Show>}</Show>
      {props.children}
    </div>
  );
}
