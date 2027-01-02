// Today's Needs you: what waits for the person, as two cards beside the
// timeline or as a page. The page lists every card in one order
// (needs.ts `rankedCards`) and opens one of them; after a decision the next
// opens. What only needs knowing ends the list: agents held back, paused or
// stopped at the AI limit, and what AI runs left off, in no count.
import { batch, createComputed, createContext, createEffect, createMemo, createResource, createSignal, createUniqueId, For, getOwner, on, onCleanup, onMount, runWithOwner, Show, Suspense, untrack, useContext, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { Dynamic } from "solid-js/web";
import { CalendarDays, ChevronRight, FileText, Folder, Globe, GraduationCap, Mail, MapPin, NotebookPen, Plug, Puzzle, Target, Users, X } from "lucide-solid";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, AiRun, LeftOffItem } from "../types";
import { startAsked, type FileFound } from "../capture";
import type { ExtensionHost } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { keysFor } from "../collection_keys";
import { attempt, notice } from "../notify";
import { causeOf, fixOf, withoutPage } from "../run_result";
import { acceptVerb, isOffer, isTalk, kindSummary, summaryText, TOOL_OFFER, type BulkVerb } from "../ai_session";
import { hideUntilSent } from "../later_dismissed";
import { noteTitle } from "../format";
import { filingReason, filingTitle, pageOf } from "../filing";
import { offerOff, turnOff, type OffOffer } from "../suggest_off";
import type { PolicyKind } from "../suggest_policy";
import { askDetail, askTitle, dismissAskLater } from "../ask_later";
import { isTyping, overlayOpen } from "../keys";
import { nextTask } from "../next_task";
import { textScale } from "../text_size";
import { openTwin } from "../task_twin";
import { listShortcut } from "../shortcuts";
import { askText, resultCards, stateLine } from "../browser_task";
import { acceptedLast } from "../notification_rows";
import { accessNeeds, asksToAnswer, browserNeeds, cardKey, cardToShow, change, channelNeeds, dismissQuestion, dropPaused, dropRemoteQuestion, dropToStart, heldSets, laterDismissed, laterKey, leftOffItems, lists, offersOf, openQuestions, proposalSets, putBack, putOff, putOffCount, quoteTitle, rankedCards, refreshNeeds, PEOPLE, remoteQuestions, setCardToShow, showCard, setTrayAnswering, sheetNeeds, takeBack, todayOf, trayAnswering, unlessGone, workflowsToStart, type AccessNeed, type AskedAbout, type BrowserNeed, type ChannelNeed, type Decided, type PausedWorkflow, type RankedCard, type RemoteQuestion, type Saved, type SheetNeed, type ToStart } from "../needs";
import { overdueWords } from "../views/slipped";
import { addLeftOff, TITLE_OPEN, undoLeftOff } from "../left_off";
import { agentStatus, askedOn, askerOf, cardTitle, heldKey, needRows, noteName, projectOfSet, projectOfTask, setWords, sourceOf, type AgentStatus, type Mark, type NeedRow } from "../needs_rows";
import { setTitle, tuning } from "../needs_titles";
import { answerInChannel, answerQuestion, hasWords, replyTo, type Answered } from "../question_reply";
import { channelsOf, GENERAL, type Reply as ChannelReply } from "../channels";
import { askWord, QuestionCard } from "./channel_question";
import { MomentCard } from "./moment_card";
import { askHere } from "../asks_here";
import { planItem, workItem } from "../channel_sets";
import { cardIds, WaitingCard } from "./channel_cards";
import { dropReply, replyInTray, stopReplying, trayReplying } from "../unsent_replies";
import { conversationOf, loadConversation } from "../reply_send";
import { todayDraft } from "../tray_draft";
import { failingWatches, refreshWatches } from "../web_watches";
import { FailingWatches } from "./failing_watch";
import { followUps, refreshFollowUps, refreshStuck, stuckTasks } from "../task_agents";
import { acceptedText, canPutOff, ClockLine, createClock, NeedsBar, ProjectLine, titleIn, titleText } from "./needs_run";
import { FollowUpCard, StuckCard } from "./stuck_tasks";
import { MOVED_MS } from "../views/task_day";
import { Button } from "~/ui/button";
import { bulkWithUndo } from "~/ui/proposal-item";
import { ChangeSet, createTicks, type Ticks } from "~/ui/change-set";
import { EmptyState } from "~/ui/empty-state";
import { BackButton } from "~/ui/back-button";
import { IconButton } from "~/ui/icon-button";
import { InstructionsDiff } from "~/ui/instructions-diff";
import { Stepper } from "~/ui/stepper";
import { WRITERS } from "~/ui/work-row";
import { timePassed } from "../event_times";
import { TimePassed } from "~/ui/proposal-row";
import { heldReason } from "~/ui/proposal-item";
import { Choices, ResultList } from "~/ui/result-row";
import { ChangeRow, eventBefore } from "./change_rows";
import type { Words } from "./entry_rows";
import { CARD, createPlace, flash, holderOf, isDrawn, placesMoved, questionKey, TALK, talkCards } from "../one_place";
import { Leads } from "../one_place_links";
import { ActionArgs, askedLine, hasDetails } from "./ai_args";
import { MoreMenu } from "./settings/row";

import "../styles/needs_you.css";
import { SourceLine } from "~/ui/source-line";

// Beside the timeline: the gap between cards and the padding of their box
// (needs_you.css, today.css), the note's heading with its gap and the panel's
// padding and border, and the height from which a card that scrolls is still
// easy to read.
const GAP = 8, PAD = 4, NOTE_HEAD = 60, LEAST = 240;

// What was last decided, on the card `of`. `undo` puts it back; `send`, when
// set, is the dismiss itself, sent as the line goes. `link`: a place named
// after the text, such as Settings, Agents. `undoes`: whether it can still be put back. `out`: the sent message on its
// service.
interface Line { of: string; text: string; link?: { label: string; go: () => void }; out?: { label: string; url: string }; undo?: () => Promise<unknown>; undoes?: (() => boolean) | undefined; gone?: () => boolean; send?: () => Promise<unknown>; kinds?: PolicyKind[]; off?: OffOffer | null }

// What the cards share. A card is asked for by its key.
interface Needs {
  // Beside the timeline, where no button is filled.
  compact: () => boolean;
  hidden: () => boolean;
  decided: (key: string) => Decided;
  accept: (bulkKey: string, actions: AiAction[]) => Promise<void>;
  dismissSet: (actions: AiAction[], title: string) => Promise<void>;
  // `keys`: those that go with it, when it stands for several. `kinds`: what
  // each of them was a suggestion of.
  dismissLater: (key: string, text: string, send: () => Promise<unknown>, keys?: string[], kinds?: PolicyKind[]) => void;
  turnOff: (line: Line) => void;
  say: (line: Line) => void;
  // `keyboard`: the focus follows to the card that comes back.
  undo: (line: Line, keyboard?: boolean) => Promise<void>;
  // A set's ticks, kept while its card is off the page.
  ticks: (key: string) => Ticks;
  focusBox: () => void;
}
const NeedsContext = createContext<Needs>();
const useNeeds = () => useContext(NeedsContext)!;

const ReplyCard = lazy(() => import("./reply_card"));
const AccessCard = lazy(() => import("./access_card"));
const SamePersonCard = lazy(() => import("./same_person"));
const BrowserResults = lazy(() => import("./browser_task").then((m) => ({ default: m.Results })));
// A browser task's results, which are added or discarded as under its answer.
const isResults = (actions: AiAction[]) => actions.length === 1 && actions[0]!.tool === "notes_add_results";

const MARKS: Record<Mark, typeof Mail> = {
  ai: WRITERS.ai.icon, workflow: WRITERS.workflow.icon, agent: WRITERS.agent.icon, client: Plug, browser: Globe, message: Mail,
  booking: CalendarDays, extension: Puzzle, journal: NotebookPen, note: FileText, people: Users, place: MapPin,
  study: GraduationCap, goal: Target, project: Folder, date: CalendarDays
};

// The `n` cards to show beside the timeline. While one of those shown (`was`)
// is in use, they all stay, and a new one shows only where it doesn't move that one.
function firstCards(keys: string[], was: string[], n: number, inUse: (key: string) => boolean) {
  const kept = was.filter((key) => keys.includes(key));
  const used = kept.filter(inUse);
  if (!used.length) return keys.slice(0, n);
  const shown = new Set(kept.length > n ? used : kept);
  const [first] = used;
  const before = () => [...shown].filter((key) => keys.indexOf(key) < keys.indexOf(first)).length;
  for (const key of keys) {
    if (shown.size >= n) break;
    if (keys.indexOf(key) > keys.indexOf(first) || before() < was.indexOf(first)) shown.add(key);
  }
  return keys.filter((key) => shown.has(key));
}

// What the member uses in the column, which has the room while the rest is folded:
// a card, or a thing in the day's note. `open`: the card that had the focus then.
// At most `n` cards show, no higher than all were before (`most`), or the note
// would get less room than it had.
interface Lead { el: Element; card: boolean; open: Element | null; n: number; most: number }

// The cards that show folded: those that did (`was`), with the next one in the
// place of one that went. A new one moves nothing, and shows in the count.
function foldedCards(keys: string[], was: string[], n: number) {
  const shown = new Set(was.filter((key) => keys.includes(key)));
  for (const key of keys) if (shown.size < n) shown.add(key);
  return keys.filter((key) => shown.has(key));
}

// What the member can use in the day's note, the closest first.
const THINGS = ".answer-sheet, .ai-question, .uc-set, .ai-drawing, .tray-reply, .ai-answer";
const CONTROLS = "button, a, input, select, textarea, label";
// It was finished, dismissed or folded, or it is gone.
const ended = (el: Element) => !el.isConnected || !isDrawn(el) || el.matches("[data-done], [data-folded], [data-settled]") || !el.querySelector(CONTROLS);

// Built anew for each workspace: the page can stay open through a switch, and
// nothing of the last one may show, also once an answer it waited for comes.
export default function NeedsYou(props: NeedsProps) {
  const store = useStore(props.store);
  return <Show when={`${store().generation}`} keyed><Waiting {...props} /></Show>;
}

interface NeedsProps {
  store: Store;
  nav: Nav;
  // Shows this many cards and no more, beside the timeline.
  compact?: number | undefined;
  // Drawn, but out of sight.
  hidden?: boolean;
  // Escape, on the page.
  back?: (() => void) | undefined;
  // Told whether an Undo line shows beside the timeline.
  undoing?: (on: boolean) => void;
  // Told whether Today's box is turned to the open card's question.
  asking?: (on: boolean) => void;
}

function Waiting(props: NeedsProps) {
  const store = useStore(props.store);
  const now = useNow();
  const owner = getOwner();
  const { generation } = props.store;
  const compact = () => !!props.compact;
  const listed = createMemo(() => !compact() && !props.hidden);
  const [line, setLast] = createSignal<Line | null>(null);
  // Without one whose changes were undone with Ctrl+Z or in another place.
  const last = () => (line()?.gone?.() ? null : line());
  const today = () => (store(), todayOf(props.store));
  const inTalk = createMemo(() => new Set(talkCards()(store())));
  const ranked = createMemo(() => (store(), rankedCards(props.store).filter((c) => !inTalk().has(c.key))));
  const live = createMemo(() => new Set(ranked().map((c) => c.key)));
  // The cards of this visit to the page. Each keeps its place, also one that
  // went, as Undo can bring it back; a new one goes to the end of its rank.
  const places = createMemo<RankedCard[]>((was) => {
    if (!listed()) return ranked();
    const all = [...was];
    for (const card of ranked()) {
      if (all.some((c) => c.key === card.key)) continue;
      const at = all.findIndex((c) => c.rank > card.rank);
      all.splice(at < 0 ? all.length : at, 0, card);
    }
    return all;
  }, []);
  const cardKeys = createMemo(() => places().map((c) => c.key).filter((key) => live().has(key)));
  const held = createMemo(() => (store(), heldSets(props.store)));
  const isHeld = (key: string) => held().some((set) => heldKey(set) === key);
  const rows = createMemo(() => (listed() || !live().size ? (store(), now(), needRows(props.store)) : new Map<string, NeedRow>()));

  // Beside the timeline, the first cards.
  const [lead, setLead] = createSignal<Lead | null>(null);
  const top = createMemo((was: string[]) => (!props.compact ? [] : lead() ? foldedCards(cardKeys(), was, lead()!.n) : firstCards(cardKeys(), was, props.compact, (key) => holds(key))), [], { equals: (a, b) => a.join("\n") === b.join("\n") });

  // On the page, the card that is open. In a narrow one it takes the list's
  // place, once `inCard`.
  const [open, setOpen] = createSignal<string | null>(null);
  const [inCard, setInCard] = createSignal(false);
  // As CSS decides (needs_you.css), so that the two can't disagree.
  const [wide, setWide] = createSignal(typeof ResizeObserver !== "function");
  const cardShown = createMemo(() => !!open() && (wide() || inCard()));
  // The person types in the card or its box.
  const [writing, setWriting] = createSignal(false);
  const questionOf = (key: string | null) => (key?.startsWith("question:") ? key.slice(9) : null);
  // A card that went elsewhere stays open while words are typed in it, so that
  // the next letters don't go to another card.
  const stays = (key: string) => live().has(key) || isHeld(key) || (last()?.of !== key && (writing() || hasWords(questionOf(key) ?? "")));
  createComputed(() => {
    if (!listed()) return void batch(() => { setOpen(null); setInCard(false); });
    const key = open();
    if (key && stays(key)) return;
    const all = places();
    // One the Reviewer held back is a card of its own once restored.
    const at = Math.max(0, all.findIndex((c) => c.key === key?.replace(/^held:/, "")));
    setOpen(all.slice(at).find((c) => live().has(c.key))?.key ?? cardKeys().at(-1) ?? null);
  });
  // A press meant for the card that was there before must not decide this one.
  let changed = 0;
  // `abs`, as a clock set back would otherwise block presses until it catches up.
  const settling = () => Math.abs(Date.now() - changed) < MOVED_MS;
  const settle = () => { changed = Date.now(); };
  createEffect(on(top, settle, { defer: true }));

  let list!: HTMLDivElement;
  let pane: HTMLElement | undefined;
  let box: HTMLDivElement | undefined;
  const page = () => list.closest(".today-timeline") ?? list;
  const tray = () => list.closest(".today-timeline")?.querySelector<HTMLElement>(":scope > .today-tray") ?? null;
  const focusBox = () => tray()?.querySelector("textarea")?.focus();
  const focusTitle = () => {
    if (!box || !cardShown()) return;
    const to = titleIn(box) ?? box;
    if (!to.hasAttribute("tabindex") && !to.matches("button")) to.tabIndex = -1;
    to.focus({ preventScroll: true });
  };
  const lostFocus = (at = document.activeElement) => !at || at === document.body || at.matches("h1") || !isDrawn(at);
  // What scrolls the page while it is narrow, and where its list was.
  const scroller = () => { let el: HTMLElement | null = list; while (el && !(el.scrollHeight > el.clientHeight && /auto|scroll/.test(getComputedStyle(el).overflowY))) el = el.parentElement; return el; };
  let listTop = 0;
  const go = (key: string) => {
    const narrow = !wide(), from = narrow ? scroller() : null;
    if (narrow && !inCard()) listTop = from?.scrollTop ?? 0;
    // Also for the card that was open last, which takes the list's place.
    if (narrow) settle();
    batch(() => { setOpen(key); setInCard(true); });
    if (from) from.scrollTop = 0;
    focusTitle();
  };
  const toList = () => {
    const key = open();
    setInCard(false);
    const el = scroller();
    if (el) el.scrollTop = listTop;
    const row = [...list.querySelectorAll<HTMLElement>("[data-need-row]")].find((r) => r.dataset.needRow === key);
    row?.focus({ preventScroll: true });
    row?.scrollIntoView?.({ block: "nearest" });
  };
  const step = (by: 1 | -1) => {
    const all = cardKeys(), next = all[all.indexOf(open() ?? "") + by];
    if (next) go(next);
  };
  createEffect(on(open, (key, was) => {
    if (pane) pane.scrollTop = 0;
    if (!key || !was) return;
    settle();
    if (wide()) [...list.querySelectorAll<HTMLElement>("[data-need-row]")].find((r) => r.dataset.needRow === key)?.scrollIntoView?.({ block: "nearest" });
    const at = document.activeElement;
    if (lostFocus(at) || pane?.contains(at) || tray()?.contains(at)) focusTitle();
  }));
  // The service is asked who each message answers, as its row says that.
  createEffect(() => {
    if (!listed()) return;
    store();
    for (const [a] of proposalSets(props.store)) if (a.reply && !untrack(() => conversationOf(a.id))) void loadConversation(props.store, a.id);
  });

  // Today's box is turned to the open card's question, and to no other.
  const turned = createMemo(() => {
    const id = questionOf(open());
    return !!id && (trayAnswering()?.id === id || (store(), !trayAnswering() && trayReplying(props.store)?.to.id === id));
  });
  const offerOpen = () => offersOf(props.store).find((o) => laterKey.offer(o) === open());
  const asked = () => (store(), openQuestions(props.store));
  const remote = () => (store(), remoteQuestions(props.store));
  // The card of an agent's question in a channel is drawn from what is known of
  // it there. While there is one, or its line with Undo, news of channels is heard.
  const inChannels = createMemo(() => remote().flatMap((q) => q.channel_question ?? []));
  const ofChannels = createMemo(() => (store(), channelNeeds(props.store)));
  createComputed(() => { for (const q of [...inChannels(), ...ofChannels().flatMap((n) => n.plans ?? [])]) untrack(() => channelsOf(props.store).hear(q)); });
  const hears = createMemo((was: boolean) => was || !!inChannels().length || !!ofChannels().length, false);
  createEffect(() => { if (hears()) untrack(() => channelsOf(props.store).watch()); });
  const ownQuestion = (run: AiRun): RemoteQuestion => ({ id: run.id, at: run.created_at, workflow_name: null, question: { text: run.question!.text, options: run.question!.options }, conversation_id: run.conversation_id });
  const askedAs = (id: string) => { const run = asked().find((r) => r.id === id); return run ? ownQuestion(run) : remote().find((q) => q.id === id); };
  // Only the capture box acts on what its answers start.
  const turnQuestion = (q: RemoteQuestion) => { q.capture ? replyInTray(props.store, q, q.question.text) : replyTo(props.store, q).turn(); };
  const turnBox = () => untrack(() => {
    const id = questionOf(open()), offer = offerOpen();
    if (offer) return void setTrayAnswering({ extensionId: offer.extensionId, id: offer.id });
    const q = id && askedAs(id);
    if (q) turnQuestion(q);
  });
  createEffect(on(() => (cardShown() ? open() : null), (key) => {
    if (!key) return;
    const id = questionOf(key), offer = untrack(offerOpen);
    if (!id && !offer) return;
    turnBox();
    onCleanup(() => {
      if (untrack(trayAnswering)?.id === (id ?? offer!.id)) setTrayAnswering(null);
      if (id && props.store.captureChat.replyOpen === id) stopReplying(props.store);
    });
  }));
  const boxOn = createMemo(() => cardShown() && (turned() || (!!trayAnswering() && `offer:${trayAnswering()!.extensionId}:${trayAnswering()!.id}` === open())));
  createEffect(() => props.asking?.(boxOn()));

  // A new line sends the dismiss that waited behind the one before.
  const say = (line: Line | null) => {
    const before = untrack(last);
    setLast(line);
    if (before?.send && before !== line) void attempt(before.send);
  };
  const sendAll = () => say(null);
  // While the store still sends to the workspace being left.
  const sendBeforeLeaving = () => { if (props.store.leaving) sendAll(); };
  // A set can hold several talks, which go one by one.
  const decided = (of: string): Decided => (text, undo, undoes) => { settle(); say({ of, text, undoes, ...(undo && { undo }) }); };

  // Dismiss leaves a line with Undo. Where the server strips a dismissed
  // change, the dismiss is sent when the line goes; elsewhere it is sent
  // now and Undo puts the changes back.
  const bulk = async (key: string, actions: AiAction[], verb: BulkVerb) => {
    // The first press tells how it went.
    if (props.store.ai.bulks.get(key)?.running) return false;
    const undone = await bulkWithUndo(props.store, key, actions, verb);
    if (undone === false || props.store.stale(generation)) return false;
    const failed = props.store.ai.bulks.get(key)?.failed ?? [];
    // A change that the server took and couldn't make leaves the list too.
    const unmade = verb === "apply" ? actions.map((a) => props.store.ai.latest(a)).find((a) => a.status === "failed") : undefined;
    if (failed.length || unmade) notice({ kind: "failed", text: failed[0]?.error ?? unmade!.error ?? "That didn't work." });
    return failed.length === 0;
  };
  const accept = async (key: string, actions: AiAction[]) => {
    await bulk(key, actions, "apply");
    // Also when others of the set were refused.
    const made = actions.map((a) => props.store.ai.latest(a)).filter((a) => a.status === "applied");
    if (!made.length || props.store.stale(generation)) return;
    const undoable = made.filter((a) => a.undoable);
    const asked = askedLine(made[0]);
    const title = setTitle(props.store, made);
    const text = asked ? `${made[0].tool === "facts_end" ? "Not any more:" : "Removed"} ${asked}` : title === kindSummary(made) ? kindSummary(made, true) : acceptedText(title);
    const left = () => undoable.filter((a) => props.store.ai.latest(a).status === "applied");
    settle();
    say({ of: cardKey.changes(actions), text, ...(undoable.length && { undo: () => bulk(`${key}:undo`, left(), "undo"), gone: () => (store(), !left().length) }) });
  };
  // A dismiss that waits, sent when its line goes. A switch of workspace
  // clears the notices shown before it ends.
  const sendHidden = (keys: string[], send: () => Promise<unknown>) => async () => {
    try { await send(); } catch (e) { await props.store.leaving; throw e; } finally { hideUntilSent(keys, false); }
  };
  const dismissSet = async (actions: AiAction[], title: string) => {
    // By the changes, not the run: People pages' rows of one run are
    // dismissed one by one, each with its own line.
    const of = cardKey.changes(actions);
    const ids = actions.map((a) => a.id);
    const key = `needs:${ids.join(",")}`;
    const done = (line: Omit<Line, "of">) => { settle(); say({ of, ...line }); };
    // A dismissed offer of Auto says where the member can still turn it on.
    if (actions[0]?.tool === "workflows_set_level") {
      const path = `workflows?workflow=${String(actions[0].arguments.workflow)}`;
      if (await bulk(key, actions, "reject")) {
        done({ text: "You can turn on Auto in", link: { label: "Workflows", go: () => props.nav.go(path) }, undo: () => bulk(`${key}:back`, actions, "reopen") });
      }
      return;
    }
    const text = askedLine(actions[0]) ? `Kept ${askedLine(actions[0])}` : `${isResults(actions) ? "Discarded" : "Dismissed"} ${quoteTitle(title)}`;
    // The server can't put back what a dismiss strips: changes of runs
    // that read encrypted records (`read_updated_at` marks a device's) or
    // that write an encrypted note.
    const strips = keysFor(props.store).encryptedCollections().length > 0
      || actions.some((a) => a.read_updated_at)
      || (await Promise.all(actions.map((a) => props.store.sealsNoteOf(a)))).some(Boolean);
    if (props.store.stale(generation)) return;
    if (strips) {
      done({ text, undo: async () => hideUntilSent(ids, false), send: sendHidden(ids, async () => {
        const failed = (await props.store.ai.bulk(key, actions, "reject")).find((f) => !f.refused);
        if (failed) throw new Error(failed.error);
      }) });
      return void hideUntilSent(ids, true);
    }
    if (await bulk(key, actions, "reject")) done({ text, undo: () => bulk(`${key}:back`, actions, "reopen") });
  };
  const dismissLater = (key: string, text: string, send: () => Promise<unknown>, keys = [key], kinds: PolicyKind[] = []) => {
    // A dismissal is counted once its line goes: neither these nor the last.
    const uncounted = [...kinds, ...untrack(last)?.kinds ?? []];
    const off = offerOff(props.store, kinds, uncounted);
    // The line first: its Undo then takes the focus before the app's focus
    // watcher sees that the card is gone and moves it to the page's heading.
    // An item whose dismiss fails shows again beside the notice.
    say({ of: key, text, undo: async () => hideUntilSent(keys, false), send: sendHidden(keys, send), kinds, off });
    hideUntilSent(keys, true);
  };
  const switchOff = (line: Line) => {
    const { text, undo } = turnOff(props.store, line.off!.kind);
    say({ of: line.of, text, undo: async () => undo() });
  };
  const undo = async (line: Line, keyboard = false) => {
    setLast(null);
    const at = document.activeElement, was = open();
    let undone: unknown = true;
    undoing++;
    const ran = !line.undo || await attempt(async () => { undone = await line.undo!(); });
    undoing--;
    if (!ran || undone === false) { if (!last()) setLast(line); return; }
    // The store tells of a queued write a moment later.
    if (!live().has(line.of)) await new Promise<void>(nextTask);
    if (listed()) {
      // Not once the person has gone on to another card, or types.
      if (live().has(line.of) && open() === was && !writing()) go(line.of);
      else if (lostFocus()) focusTitle();
      return;
    }
    const now = document.activeElement;
    // Not once the member has moved the focus. It is on the page or its
    // heading after the Undo button has gone.
    if (!keyboard || (now !== at && !lostFocus(now))) return;
    const card = [...list.querySelectorAll<HTMLElement>("[data-need]")].find((c) => c.dataset.card === line.of);
    if (!card) return;
    // fit can have hidden it already, and shows a card in use.
    card.removeAttribute("inert");
    card.focus();
    fit();
  };

  const runAsked = async (w: ToStart) => {
    try {
      if (!(await startAsked(props.store, w.workflow_id, w.id))) return;
      props.store.captureChat.workflowAnswered(w.id, true);
      settle();
      say({ of: laterKey.start(w), text: `Started “${w.workflow_name}”`, link: { label: "Open workflow", go: () => props.nav.go(`workflows?workflow=${w.workflow_id}`) } });
    } catch (e) {
      // A start that failed can use up the request.
      void refreshNeeds(props.store);
      throw e;
    }
  };
  const dismissStart = async (w: ToStart) => {
    await unlessGone(props.store.api.dismissAskedWorkflow(w.id));
    dropToStart(w.id);
    props.store.captureChat.workflowAnswered(w.id, false);
  };

  const clock = createClock();
  const tomorrow = () => {
    const of = open();
    if (!of || !box || settling() || !canPutOff(props.store, of)) return;
    const set = proposalSets(props.store).find((s) => cardKey.changes(s) === of) ?? [];
    // Several talks, or talks with other changes, have no title that reads
    // well in a line.
    const named = set.length > 1 && set.some(isTalk) ? `${set.length} ${set.every(isTalk) ? "talks" : "changes"}` : quoteTitle(titleText(box));
    say({ of, text: `Back tomorrow: ${named}`, undo: async () => takeBack(props.store, of) });
    putOff(props.store, of);
  };

  const cards = () => [...list.querySelectorAll<HTMLElement>("[data-need]:not([inert])")];
  // A card in use: it has the focus, its draft is open, Today's box answers it
  // or its request runs.
  // The focus doesn't keep it from making way for one that Undo brings back.
  let undoing = 0;
  const inUse = (card: HTMLElement) => (!undoing && card.contains(document.activeElement)) || (!!card.dataset.question && untrack(trayAnswering)?.id === card.dataset.question) || !!card.querySelector(".reply-field, .reply-sending") || card.getAttribute("aria-busy") === "true";
  const holds = (key: string) => cards().some((c) => c.dataset.card === key && inUse(c));
  const current = () => cards().find((c) => c.contains(document.activeElement)) ?? null;
  // Beside the timeline, the card that has the focus and its place. When it
  // goes, the card that takes its place has the focus, or else the line with
  // Undo, also after the app's focus watcher chose the page's heading.
  let focused: { card: HTMLElement; at: number } | null = null;
  const follow = () => {
    if (!focused) return;
    const at = document.activeElement;
    const left = at && at !== document.body && !at.matches("h1") && !at.closest(".needs-done");
    if (!compact() || props.hidden || (focused.card.isConnected ? !focused.card.contains(at) : left)) focused = null;
    else if (!focused.card.isConnected) {
      const all = cards();
      const to = all[Math.min(focused.at, all.length - 1)] ?? list.querySelector<HTMLElement>(".needs-done :is(button, a)");
      to?.focus({ preventScroll: true });
    }
  };
  // Beside the timeline, shows the cards that fit whole, and the first one
  // always. The day's note gives way to that one: to one line and its box
  // (`data-note="fold"`), or in a short tile to its heading and box ("head"), then
  // to its box. While the member uses something (`lead`), the other cards are
  // folded, and the note too where that is a card. Reads only sizes that the
  // outcome leaves as they are, so that it can't go back and forth.
  const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => { fit(); steady(false); }) : null;
  const watched = new WeakSet<Element>();
  const watchSize = (el: Element) => { if (!watched.has(el)) { watched.add(el); sizes?.observe(el); } };
  const fit = () => {
    place();
    keepFoot();
    placesMoved();
  };
  // In a narrow page the open card's buttons stay in view over its text, above
  // the box, unless they would take more than half of the height.
  const keepFoot = () => {
    const foot = compact() ? null : pane?.querySelector<HTMLElement>(".uc-foot, .needs-actions, .reply-foot");
    if (!foot) return;
    watchSize(foot);
    const under = tray()?.offsetHeight ?? 0, height = (list.closest(".main, .widget-body")?.clientHeight ?? 0) - under;
    pane!.toggleAttribute("data-foot", foot.offsetHeight <= height / 2);
    pane!.style.setProperty("--foot-under", `${under}px`);
    pane!.style.setProperty("--foot", `${under + foot.offsetHeight}px`);
  };
  // The newest question under an entry that has no card here: which person was
  // meant, or whether to run a workflow. The cards give way to it where the note
  // would be folded, and in a short tile only their heading stays (`data-asked`).
  const QUESTION = ".tray-entry.waiting .tray-asked, .tray-done .uc-results[data-asks] .uc-choices";
  const questionInNote = () => [...tray()?.querySelectorAll(QUESTION) ?? []].at(-1) ?? null;
  // The one that has a short tile, and the page that is watched for them.
  let inTile: Element | null = null, asksIn: Element | null = null, question: Element | null = null;
  // One comes under an entry, or is answered.
  const asks = new MutationObserver(() => {
    const was = question;
    if (was === (question = questionInNote())) return;
    if (was && !was.matches(QUESTION) && untrack(lead)?.el === was) turn(null);
    else fit();
  });
  onCleanup(() => asks.disconnect());
  const toQuestion = (el: Element) => {
    const log = logOf(), from = el.closest(".uc-results") ?? el;
    if (log) log.scrollTop += from.getBoundingClientRect().top - log.getBoundingClientRect().top;
  };
  const place = () => {
    const columns = list.closest<HTMLElement>(".today-timeline");
    const short = !columns?.hasAttribute("data-columns");
    if (untrack(lead) && (short || !compact() || props.hidden)) setLead(null);
    const on = untrack(lead);
    const all = [...list.querySelectorAll<HTMLElement>("[data-need]")];
    for (const c of all) foldCard(c, !!on && c !== on.el && c !== on.open);
    columns?.toggleAttribute("data-lead", !!on && !on.card);
    const question = compact() && !props.hidden && !all.some(inUse) ? questionInNote() : null;
    const asked = question !== spared ? question : null;
    const here = short ? asked : null, before = inTile;
    inTile = here;
    columns?.toggleAttribute("data-asked", !!here);
    if (columns && columns !== asksIn) asks.observe(asksIn = columns, { childList: true, subtree: true, attributes: true, attributeFilter: ["class"] });
    // The cards' list is hidden, so there is nothing to measure.
    if (here) {
      columns!.removeAttribute("data-note");
      if (here !== before) toQuestion(here);
      return;
    }
    const height = compact() && !props.hidden && list.getClientRects().length ? columns!.clientHeight : 0;
    const composer = columns?.querySelector<HTMLElement>(":scope > .today-tray > .composer");
    if (columns) [columns, ...all, ...(composer ? [composer] : [])].forEach(watchSize);
    if (!height) {
      for (const c of all) { c.removeAttribute("inert"); c.removeAttribute("data-last"); }
      return columns?.removeAttribute("data-note");
    }
    const line = list.querySelector<HTMLElement>(":scope > .needs-done");
    const section = list.closest(".tl-needs")!;
    const above = list.getBoundingClientRect().top - section.getBoundingClientRect().top;
    const room = height - above - PAD - (parseFloat(getComputedStyle(section).paddingBottom) || 0) - (line ? line.offsetHeight + GAP : 0);
    const whole = (c: HTMLElement) => c.scrollHeight + c.offsetHeight - c.clientHeight;
    const size = (c: HTMLElement) => (c.hasAttribute("data-folded") ? titleEnd(c) : whole(c));
    // The one line of the note, its heading and box, and what the card in use keeps.
    const note = on?.card ? (composer?.offsetHeight ?? 0) + 72 * textScale() + Math.min(whole(on.el as HTMLElement), LEAST) + GAP : Math.max(height * 0.36, 226);
    let used = 0, shown = 0, full = false;
    const later = on ? -1 : all.findIndex((c, i) => i > 0 && inUse(c));
    all.forEach((c, i) => {
      if (on?.card && c === on.el) return c.removeAttribute("inert");
      const at = used ? used + GAP : 0;
      // The one in use shrinks under those before it, while that leaves it room.
      const first = later > 0 && i < later ? at + whole(c) + GAP + LEAST <= room - note : !i;
      const show = first || i === later || (!full && shown < (on?.n ?? props.compact!) && at + size(c) <= Math.min(room - note, on?.most ?? Infinity));
      c.toggleAttribute("inert", !show);
      if (!show) return void (full = true);
      used = at + size(c);
      shown++;
    });
    const last = on?.card ? on.el : all.filter((c) => !c.hasAttribute("inert")).at(-1);
    for (const c of all) c.toggleAttribute("data-last", c === last);
    const status = list.querySelector(":scope > .needs-status");
    const wanted = Math.min(used || (status?.scrollHeight ?? 0), LEAST);
    if (on ? !on.card : wanted <= room - note) columns!.removeAttribute("data-note");
    else if (!on && asked) {
      setLead({ el: asked, card: false, open: null, n: fewest(), most: most(cards().map((c) => c.offsetHeight)) });
      place();
      toQuestion(asked);
    } else columns!.dataset.note = !short ? "fold" : wanted <= room - (composer?.offsetHeight ?? 0) - NOTE_HEAD ? "head" : "box";
  };

  // The thing whose folded cards the member opened. They stay open until
  // another one is used.
  let spared: Element | null = null;
  // The press that moved the column, whose second press decides nothing else.
  let shifted = { at: 0, by: null as Element | null };
  let frame = 0, moving: Animation[] = [], keeps: ResizeObserver | undefined;
  // Where the log's top rests while it has the room. A card that goes or comes
  // over it moves what is in the log only as far as it can't scroll.
  let rest = 0;
  const logOf = () => tray()?.querySelector<HTMLElement>(":scope > .ai-answer") ?? tray()?.querySelector<HTMLElement>(":scope > .tray-log");
  const steady = (scroll: boolean) => {
    const log = logOf();
    if (!log || moving.length || !untrack(lead)) return;
    const { top } = log.getBoundingClientRect();
    if (scroll && top !== rest) log.scrollTop += top - rest;
    rest = top;
  };
  const gridRows = () => getComputedStyle(page()).gridTemplateRows;
  // The column as it is, which a press is measured by before it does its work.
  const look = (card?: Element | null) => ({
    rows: gridRows(), heights: new Map(cards().map((c) => [c, c.offsetHeight])),
    scrolls: [logOf(), card as HTMLElement].filter((el) => !!el?.getClientRects().length).map((el) => ({ el: el!, top: el!.getBoundingClientRect().top, at: el!.scrollTop }))
  });
  // Turns the room over to `next`. What scrolls keeps its place on the screen as
  // its top moves, as far as it can scroll.
  const turn = (next: Lead | null, by: Element | null = null, before = look(untrack(lead)?.card ? untrack(lead)!.el : null)) => {
    const was = untrack(lead), log = logOf();
    for (const a of moving) a.cancel();
    cancelAnimationFrame(frame);
    settle();
    setLead(next);
    fit();
    const keep = () => before.scrolls.every(({ el, top, at }) => {
      if (!el.getClientRects().length) return true;
      const to = at + el.getBoundingClientRect().top - top;
      el.scrollTop = to;
      return Math.abs(el.scrollTop - to) < 2;
    });
    // By the layout as it ends up.
    if (!keep()) shifted = { at: Date.now(), by };
    const ease = { duration: 200, easing: "cubic-bezier(0.23, 1, 0.32, 1)" };
    const now = cards().map((c) => [c, before.heights.get(c) ?? 0, c.offsetHeight] as const).filter(([, from, to]) => from !== to);
    moving = document.documentElement.dataset.motion === "off" || !list.animate ? [] : [
      (page() as HTMLElement).animate([{ gridTemplateRows: before.rows }, { gridTemplateRows: gridRows() }], ease),
      ...now.map(([c, from, to]) => c.animate([{ height: `${from}px` }, { height: `${to}px` }], ease))
    ];
    const step = () => {
      keep();
      if (moving.some((a) => a.playState === "running")) return void (frame = requestAnimationFrame(step));
      moving = [];
      keeps?.disconnect();
      steady(false);
      // The smaller log still shows what has the focus, such as the last Undo.
      nextTask(() => reveal());
    };
    const reveal = () => {
      const at = log?.contains(document.activeElement) ? document.activeElement : was && !by ? was.el.querySelector(".asheet-foot") : null;
      if (at && log?.contains(at)) at.scrollIntoView?.({ block: "nearest" });
    };
    // Made here, so that it has the last word after keepEnd (lib/keep_end.ts).
    keeps?.disconnect();
    if (moving.length && log) (keeps = new ResizeObserver(() => { keep(); })).observe(log);
    step();
  };
  const most = (heights: Iterable<number>) => [...heights].reduce((sum, height) => sum + height + GAP, -GAP);
  const fewest = () => Math.min(3, untrack(cardKeys).length);
  const unfold = (at: HTMLElement) => {
    spared = untrack(lead)?.el ?? null;
    // First, as the cards to show go by it.
    at.focus({ preventScroll: true });
    turn(null, at);
  };
  // The note's one line: what it gave way to gives way to it.
  const openNote = (by: Element) => {
    spared = untrack(lead)?.el ?? null;
    if (spared) turn(null, by);
    const log = tray()?.querySelector<HTMLElement>(":scope > .tray-log");
    if (page().hasAttribute("data-note") && log) turn({ el: tray()!, card: false, open: null, n: fewest(), most: most(cards().map((c) => c.offsetHeight)) }, by);
    if (log) { log.tabIndex = -1; log.focus({ preventScroll: true }); }
  };
  // A press or a typed key in something that has to scroll gives it the room,
  // once the press has done its work. A slider counts when it is let go.
  const used = (e: Event) => {
    const at = e.target as Element, note = tray();
    if (e.defaultPrevented || !compact() || props.hidden || !at.closest || !page().hasAttribute("data-columns") || (e.type === "input" && at.matches("[type=range]"))) return;
    if (note?.contains(at) && at.closest(".tray-fold")) return openNote(at);
    const card = list.contains(at) ? at.closest("[data-need]:not([data-folded])") : null;
    const thing = card ?? (note?.contains(at) ? at.closest(THINGS) : null);
    if (!thing || (thing.matches(".tray-reply, .ai-answer") && !at.closest(CONTROLS))) return;
    const by = at.closest(CONTROLS) ?? at, before = look(card);
    nextTask(() => {
      const on = lead();
      if (!list.isConnected || thing === spared || on?.el === thing || ended(thing)) return;
      spared = null;
      const box = card ?? thing.closest(".tray-log, .ai-answer");
      if (on && !on.card && !card) return void setLead({ ...on, el: thing });
      if (!box || box.scrollHeight - box.clientHeight < 2) return;
      turn({ el: thing, card: !!card, open: current(), n: fewest(), most: card ? Infinity : most(before.heights.values()) }, by, before);
    });
  };
  // With nothing in focus, also not while another pane covers this one.
  const onPage = (at: EventTarget | null) => at === document.body ? !document.querySelector(".leaf.full") || !!list.closest(".leaf.full") : at instanceof Node && (list.closest(".page") ?? list).contains(at);
  // On a button of the bar of this page's own pane, such as Full screen.
  const onBar = (at: EventTarget | null) => at instanceof Element && at.closest(".tabs, .leaf-head")?.parentElement === list.closest(".leaf");
  const press = (selector: string) => {
    if (compact() ? !current() : !cardShown()) return;
    (current() ?? cards()[0])?.querySelector<HTMLButtonElement>(selector)?.click();
  };
  // The focus is on the row of another card, which no key may decide unseen.
  const onOtherRow = () => {
    const row = document.activeElement?.closest<HTMLElement>("[data-need-row]");
    return !!row && list.contains(row) && row.dataset.needRow !== open();
  };
  // Keys work from anywhere on Today's page, such as the tab just clicked,
  // and from its pane's bar, but not from another pane or a dialog.
  const onKey = (e: KeyboardEvent) => {
    if (props.hidden || isTyping(e.target)) return;
    // Words still typed after an answer went out, or a key still held.
    if (settling() && (e.key.length === 1 || e.repeat)) settle();
    if (e.defaultPrevented) return;
    const shut = document.activeElement?.closest<HTMLElement>("[data-folded][data-need]");
    if (shut && list.contains(shut)) {
      if ((e.key === "Enter" || e.key === " ") && !e.repeat) unfold(shut);
      if (e.key === "Enter" || e.key === " ") e.preventDefault();
      return;
    }
    // The focus can move to another button while Enter is down, and each
    // repeat would click it.
    if (e.repeat && e.key === "Enter" && e.target instanceof Node && list.contains(e.target)) return e.preventDefault();
    const asked = listShortcut(e);
    if (!asked && (e.ctrlKey || e.metaKey || e.altKey)) return;
    // Escape on the bar is the pane's.
    if (!onPage(e.target) && (e.key === "Escape" || !onBar(e.target))) return;
    // The timeline beside the cards has the page's other keys.
    if (compact() && (asked || !current())) return;
    // A key held down would decide the next cards too.
    if (e.repeat && !asked) return;
    const key = e.key.toLowerCase();
    if (asked === "next" || asked === "previous") {
      const by = asked === "next" ? 1 : -1;
      if (cardShown()) step(by);
      else {
        const all = [...list.querySelectorAll<HTMLElement>("[data-need-row]")];
        const at = all.indexOf(document.activeElement as HTMLElement);
        all[Math.max(0, Math.min(all.length - 1, at + (at < 0 ? 1 : by)))]?.focus();
      }
    } else if (asked) return;
    else if (key === "escape" || key === "s" || key === "t") {
      if (compact() || e.shiftKey || overlayOpen()) return;
      if (key === "escape") cardShown() && !wide() ? toList() : props.back?.();
      else if (cardShown() && !settling()) key === "s" ? step(1) : onOtherRow() || tomorrow();
    // What was left off is no card, so its keys must not decide the open one.
    } else if (document.activeElement?.closest("[data-left-off]") || onOtherRow()) return;
    else if (key === "a") press("[data-key=a], .uc-decide .accept");
    else if (key === "d") press("[data-key=d], .uc-decide button:not(.accept)");
    else if (key === "e") press("[data-key=e]");
    else return;
    e.preventDefault();
  };

  createEffect(on(listed, (now) => {
    if (!now) return clock.stop();
    void refreshNeeds(props.store);
    void refreshWatches(props.store);
  }));
  // Beside the timeline too, as they can come before the cards it shows.
  createEffect(on([listed, () => !props.hidden], ([, shown]) => {
    if (!shown) return;
    void refreshStuck(props.store);
    void refreshFollowUps(props.store);
  }));
  // An extension's own question shows once it has a place.
  void askHere(props.store, change);
  onMount(() => {
    const shown = { shown: () => !props.hidden && !props.store.stale(generation), decided };
    lists.add(shown);
    onCleanup(() => lists.delete(shown));
    const measure = () => {
      if (typeof ResizeObserver !== "function" || compact()) return;
      const grid = getComputedStyle(list).display === "grid", at = document.activeElement;
      // With the focus in the list, a narrow page shows that and not the card.
      const stay = !grid && wide() && !!at && !!list.querySelector(".needs-list")?.contains(at);
      batch(() => { if (stay) setInCard(false); setWide(grid); });
      if (stay) at.scrollIntoView?.({ block: "nearest" });
    };
    // Once the attributes that CSS goes by have changed.
    createEffect(on([listed, () => !open()], () => queueMicrotask(measure)));
    // What has the focus, once it has moved.
    const typing = () => {
      const at = document.activeElement;
      setWriting(listed() && isTyping(at) && !!at && (!!pane?.contains(at) || !!tray()?.contains(at)));
    };
    const moved = () => queueMicrotask(typing);
    const later = () => queueMicrotask(() => {
      follow();
      // The card has loaded.
      if (box && document.activeElement === box && titleIn(box)) focusTitle();
    });
    // Undo takes the focus as it shows, so a second Enter (`detail` 0) or the
    // end of a double click (2) can reach it. The rows and the pager decide
    // nothing.
    const guard = (e: MouseEvent) => {
      const target = e.target as Element;
      if (e.detail && tray()?.contains(target) && Math.abs(Date.now() - shifted.at) < MOVED_MS && !shifted.by?.contains(target)) {
        e.preventDefault();
        return e.stopPropagation();
      }
      if (e.type !== "click") return;
      const decides = compact() ? list.contains(target) : page().contains(target) && !!target.closest(".needs-box, .needs-foot, .needs-done, .today-tray");
      if (!decides) return;
      if (!settling() || (e.detail === 1 && target.closest(".needs-done"))) {
        const shut = target.closest<HTMLElement>("[data-folded][data-need]");
        if (shut) {
          e.preventDefault();
          e.stopPropagation();
          unfold(shut);
        // The button can go before its card does, and take the focus with it.
        } else if (compact() && target.closest("button:not([aria-expanded], [aria-haspopup], [data-key=e])")) current()?.focus({ preventScroll: true });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    };
    const focusIn = (e: FocusEvent) => {
      moved();
      const at = e.target as Element;
      if (listed() && (pane?.contains(at) || tray()?.contains(at))) {
        setInCard(true);
        // Another Today turned the box away.
        if (!boxOn() && box?.contains(at)) turnBox();
      }
      const card = current();
      if (card) focused = { card, at: cards().indexOf(card) };
      // In a short tile the write box brings back a question that gave way to a card.
      if (spared && !page().hasAttribute("data-columns") && at.closest(".today-tray > .composer")) {
        spared = null;
        fit();
      }
    };
    const listeners = new AbortController();
    const { signal } = listeners;
    document.addEventListener("keydown", onKey, { signal });
    for (const press of ["mousedown", "click"] as const) document.addEventListener(press, guard, { capture: true, signal });
    for (const use of ["click", "change", "input"]) document.addEventListener(use, used, { capture: true, signal });
    document.addEventListener("focusin", focusIn, { signal });
    document.addEventListener("focusout", moved, { signal });
    list.addEventListener("focusout", later, { signal });
    const over = () => { const on = lead(); if (on && ended(on.el)) turn(null); };
    const watch = new MutationObserver(() => { over(); fit(); steady(true); later(); });
    // While something has the room, until it ends.
    const ends = new MutationObserver(over);
    createEffect(() => {
      const on = lead(), note = tray();
      if (on && !on.card && note) ends.observe(note, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-folded", "data-done", "data-settled", "hidden"] });
      else ends.disconnect();
    });
    // The attributes: an open message, and the rows of a draft being edited.
    watch.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-open", "rows"] });
    const size = typeof ResizeObserver === "function" ? new ResizeObserver(measure) : null;
    size?.observe(list);
    // A dismiss still waiting is sent as the page or the window goes.
    window.addEventListener("pagehide", sendAll, { signal });
    props.store.addEventListener("save-drafts", sendBeforeLeaving, { signal });
    onCleanup(() => {
      listeners.abort();
      watch.disconnect();
      ends.disconnect();
      keeps?.disconnect();
      cancelAnimationFrame(frame);
      size?.disconnect();
      sizes?.disconnect();
      for (const name of ["data-note", "data-lead", "data-asked"]) list.closest(".today-timeline")?.removeAttribute(name);
      if (!props.store.stale(generation)) sendAll();
    });
  });

  // The card opened from a widget or the note: open on the page, or in focus
  // beside the timeline, or the Undo of the line that took its place. A
  // question can show in the open conversation that has it. A card that this
  // device doesn't hold yet is asked for first.
  const show = (key: string) => {
    const talk = holderOf(questionKey(questionOf(key) ?? ""));
    if (talk?.rank === TALK && isDrawn(talk.el)) {
      talk.el.scrollIntoView?.({ block: "nearest" });
      flash(talk.el);
      (talk.el.querySelector<HTMLElement>("button") ?? talk.el.closest("[data-ai-ui], .today-tray")?.querySelector("textarea"))?.focus({ preventScroll: true });
      return true;
    }
    if (props.hidden) return false;
    if (page().hasAttribute("data-asked")) { spared = questionInNote(); fit(); }
    const undo = last()?.of === key ? list.querySelector<HTMLElement>(".needs-done button") : null;
    if (listed() && (live().has(key) || isHeld(key))) go(key);
    else {
      const at = undo ?? (compact() ? cards().find((c) => c.dataset.card === key) : null);
      if (!at) return false;
      if (at.hasAttribute("data-folded")) unfold(at);
      at.focus({ preventScroll: true });
      at.scrollIntoView?.({ block: "nearest" });
      flash(at);
    }
    // One with no answers to pick from is typed in the box.
    const id = undo ? null : questionOf(key), q = id && askedAs(id);
    if (q && !q.question.options?.length && !q.channel_question && !q.moment) {
      turnQuestion(q);
      focusBox();
    }
    return true;
  };
  let gone = false;
  onCleanup(() => { gone = true; });
  // Whether the list is in the page and `key` is still to be shown. The list
  // is out of the page before its screen is put there (lazyScreen) and while a
  // part of it loads (Suspense), which can take seconds.
  const drawnFor = async (key: string) => {
    await new Promise<void>(nextTask);
    for (let i = 0; i < 100 && !gone && cardToShow() === key && !list.isConnected; i++) await new Promise((done) => setTimeout(done, 50));
    return !gone && cardToShow() === key && list.isConnected;
  };
  createEffect(on(cardToShow, async (key) => {
    // Left meanwhile, the next one on screen shows it.
    if (!key || !(await drawnFor(key))) return;
    if (!show(key)) {
      await refreshNeeds(props.store);
      if (!(await drawnFor(key))) return;
      show(key);
    }
    setCardToShow(null);
  }));

  createEffect(() => props.undoing?.(compact() && !!last()));
  createEffect(on([() => props.compact, () => props.hidden], () => fit()));
  const ticks = new Map<string, Ticks>();
  const needs: Needs = {
    compact, hidden: () => !!props.hidden || (!compact() && !cardShown()), decided, accept, dismissSet, dismissLater, turnOff: switchOff, say, undo, focusBox,
    ticks: (key) => ticks.get(key) ?? ticks.set(key, createTicks()).get(key)!
  };

  const questionCard = (id: string) => {
    const q = askedAs(id)!, run = asked().find((r) => r.id === id);
    return <Dynamic component={q.channel_question ? AskedInChannel : q.moment ? AskedItself : Asked} store={props.store} question={q} go={props.nav} open={() => {
      // The write box is the reply field of its own conversation.
      const own = run && props.store.ai.threads.find((t) => t.runs.includes(run))?.id === props.store.ai.boxId;
      if (!own && compact()) turnQuestion(q);
      focusBox();
    }} />;
  };
  // Kept, as names can be typed in it.
  let people: JSX.Element;
  const peopleCard = () => people ??= runWithOwner(owner, () => {
    const host = hostFor(props.store) as ExtensionHost;
    const PeopleProposals = lazy(() => host.peopleProposalView());
    return (
      <section class="needs-card" data-need data-card={PEOPLE} tabindex="-1" aria-label="People to add">
        <Suspense><PeopleProposals store={props.store} host={host} proposals={(store(), host.peopleProposals(today()))} go={(route) => props.nav.go(route)} done={(text, undo) => decided(PEOPLE)(text, undo)} /></Suspense>
      </section>
    );
  });
  const small = <T,>(key: string, find: () => T | undefined, from: string, card: SmallCard<T>) => <Small card={key} find={() => (store(), find())} from={from} {...card} />;
  // A card, built once for each key.
  const cardOf = (key: string): JSX.Element => untrack(() => {
    const id = key.slice(key.indexOf(":") + 1);
    switch (key.slice(0, key.indexOf(":"))) {
      case "changes": {
        const find = () => (store(), proposalSets(props.store).find((set) => cardKey.changes(set) === key));
        return find()![0].reply ? <Reply store={props.store} nav={props.nav} id={id} /> : <SetCard store={props.store} nav={props.nav} find={find} />;
      }
      // Read once: a card is drawn a moment longer than its item is listed.
      case "held": { const set = held().find((set) => heldKey(set) === key)!; return <HeldCard store={props.store} set={set} />; }
      case "stuck": { const item = stuckTasks(props.store).find((s) => cardKey.stuck(s) === key)!; return <Stuck store={props.store} nav={props.nav} item={item} />; }
      case "follow_up": { const item = followUps(props.store).find((f) => cardKey.followUp(f) === key)!; return <FollowUp store={props.store} nav={props.nav} item={item} />; }
      case "question": return questionCard(id);
      case "plans": case "check": return <OfChannel store={props.store} nav={props.nav} id={key} />;
      case "access": return <OfAgent store={props.store} nav={props.nav} id={key} />;
      case "sheet": return <SheetAsk store={props.store} nav={props.nav} id={id} />;
      case "browser": return <BrowserAsk store={props.store} nav={props.nav} id={id} />;
      case "offer": return <Offer store={props.store} id={key} />;
      case "start": return small(key, () => workflowsToStart(props.store).find((w) => laterKey.start(w) === key), "Workflow to run", {
        action: "Run", label: (w) => w.workflow_name, detail: (w) => askedOn(props.store, w),
        open: (w) => { const page = pageOf(props.store, w.page_id); return page && (() => props.nav.page(page.id)); },
        add: runAsked, dismiss: dismissStart
      });
      case "found": return small(key, () => props.store.captureChat.found.find((f) => laterKey.found(f) === key), "From your journal", {
        kind: () => "task", label: (f) => f.title, detail: (f) => f.quote, done: (f) => `Added “${f.title}”`,
        add: (f) => props.store.captureChat.addFound(f.key), dismiss: (f) => props.store.captureChat.dismissFound(f.key),
        undo: (f) => props.store.captureChat.dismissFound(f.key),
        all: { title: "Tasks from your journal", past: "Added", many: "tasks", keyOf: laterKey.found, items: () => (store(), props.store.captureChat.found.filter((f) => !f.added)), made: (f) => props.store.captureChat.found.some((now) => now.key === f.key && now.added) }
      });
      case "file": return small(key, () => props.store.captureChat.toFile.find((f) => laterKey.file(f) === key), "From your journal", {
        kind: () => "file", label: (f) => [`${f.filed?.title ?? filingTitle(props.store, f.block)} in ${filingPlace(props.store, f)}`, filingReason(props.store, f.block.destination_id, f.block.habits ?? {})].filter(Boolean).join(", "), detail: (f) => f.entry.text, done: (f) => `Filed “${f.filed?.title ?? f.block.title}” in ${filingPlace(props.store, f)}`,
        add: (f) => props.store.captureChat.addFiling(f.key), dismiss: (f) => props.store.captureChat.dismissFiling(f.key),
        undo: (f) => props.store.captureChat.dismissFiling(f.key, (id) => props.nav.page(id)),
        all: { title: "Entries to file", past: "Filed", many: "entries", keyOf: laterKey.file, items: () => (store(), props.store.captureChat.toFile.filter((f) => !f.filed)), made: (f) => props.store.captureChat.toFile.some((now) => now.key === f.key && now.filed) }
      });
      case "ask": return small(key, () => asksToAnswer(props.store).find((a) => laterKey.ask(a) === key), "Suggestion to answer", {
        kind: (a) => a.kind, action: "Open", label: (a) => askTitle(a, noteName(props.store, a.pageId)), detail: askDetail,
        add: async (a) => props.nav.page(a.pageId), dismiss: async (a) => dismissAskLater(props.store, a)
      });
      case "same": return <Suspense><SamePersonCard store={props.store} id={key} primary={!compact()} compact={compact()} ref={keyed(key)} done={decided(key)} /></Suspense>;
      default: return peopleCard();
    }
  });
  const lastLine = () => <Show when={last()} keyed>{(line) => <DecidedLine line={line} />}</Show>;
  const status = createMemo(() => (store(), agentStatus(props.store)));
  const watches = () => (store(), failingWatches(props.store));
  const statusLines = () => (
    <Show when={status().length || watches().length}>
      <section class="needs-status" aria-label="Agents and workflows">
        <For each={status().map((s) => s.agent.id)}>{(id) => {
          const of = createMemo((was: AgentStatus) => status().find((s) => s.agent.id === id) ?? was, untrack(status).find((s) => s.agent.id === id)!);
          return <StatusLine store={props.store} nav={props.nav} status={of()} row={row} />;
        }}</For>
        <FailingWatches store={props.store} />
      </section>
    </Show>
  );
  const row = (key: string) => {
    const at = createMemo((was: NeedRow | undefined) => rows().get(key) ?? was);
    return (
      <li>
        <button type="button" class="needs-row" data-need-row={key} aria-current={wide() && open() === key ? "true" : undefined} onClick={() => (compact() ? showCard(key) : go(key))}>
          <Dynamic component={at()?.icon ?? MARKS[at()?.mark ?? "ai"]} size={16} aria-hidden="true" />
          <span class="needs-row-title">{at()?.title}</span>
          <Show when={at()?.project}>{(name) => <span class="needs-row-project">{name()}</span>}</Show>
          <span class="needs-row-why">{at()?.why}</span>
        </button>
      </li>
    );
  };
  const nth = () => cardKeys().indexOf(open() ?? "") + 1;

  return (
    <NeedsContext.Provider value={needs}>
      <div class="needs" data-compact={compact() ? "" : undefined} data-none={open() ? undefined : ""} ref={list}>
        <Show when={compact()} fallback={<>
          <div class="needs-list" hidden={!wide() && cardShown()}>
            <Show when={cardKeys().length} fallback={<>
              <Show when={!open()}>{lastLine()}</Show>
              <EmptyState size="line" title={overdueWords(store()) ?? "Nothing needs you"} action={putOffCount(store()) ? <span>{putOffCount(store())} back tomorrow</span> : undefined} />
            </>}>
              <NeedsBar clock={clock} count={cardKeys().length} />
              <ul class="needs-rows">
                <For each={cardKeys()}>{row}</For>
              </ul>
            </Show>
            {statusLines()}
            <LeftOff store={props.store} />
          </div>
          <Show when={open()}>
            <section class="needs-open" aria-label="Open card" hidden={!cardShown()} ref={(el) => { pane = el; onCleanup(() => { pane = box = undefined; }); }}>
              <div class="needs-head">
                <Show when={!wide()}><BackButton title="Back to the list" onClick={toList} /></Show>
                <Show when={nth()}>
                  <Stepper unit="card" atStart={nth() === 1} atEnd={nth() === cardKeys().length} onStep={step}><span role="status">{nth()} of {cardKeys().length}</span></Stepper>
                </Show>
                <Show when={!wide()}><ClockLine clock={clock} /></Show>
              </div>
              {lastLine()}
              <div class="needs-box" data-focus-key="needs-card" tabindex="-1" ref={box}>
                <Show when={open()} keyed>{cardOf}</Show>
              </div>
              <Show when={(store(), canPutOff(props.store, open() ?? ""))}>
                <div class="needs-foot"><Button variant="ghost" size="sm" onClick={tomorrow}>Tomorrow</Button></div>
              </Show>
            </section>
          </Show>
        </>}>
          {lastLine()}
          <For each={top()}>{cardOf}</For>
          {/* Beside the timeline only with no card, as what the count is of. */}
          <Show when={!cardKeys().length}>{statusLines()}</Show>
        </Show>
      </div>
    </NeedsContext.Provider>
  );
}

// One run's set of changes, drawn once: `find` answers it as each sync makes
// it anew, so that the card keeps its ticks and its open "Why?".
function SetCard(props: { store: Store; nav: Nav; find: () => AiAction[] | undefined }) {
  const set = createMemo((last: AiAction[]) => props.find() ?? last, untrack(() => props.find()!));
  return untrack(set).every(isTalk) ? <TalkRows store={props.store} actions={set()} /> : <ProposalCard store={props.store} nav={props.nav} actions={set()} />;
}

// An agent or workflow that only needs knowing about: held back, stopped at
// the AI limit or paused, in small text with a quiet link each.
function StatusLine(props: { store: Store; nav: Nav; status: AgentStatus; row: (key: string) => JSX.Element }) {
  const [showHeld, setShowHeld] = createSignal(false);
  const name = () => props.status.agent.name;
  return (
    <div class="needs-status-agent">
      <p class="needs-status-line">
        <span class="needs-status-name">{name()}</span>
        <span class="needs-agent-status">
          <For each={props.status.capped}>{(w) => <WorkflowStatus store={props.store} nav={props.nav} workflow={w} capped agent={name()} />}</For>
          <For each={props.status.paused}>{(w) => <WorkflowStatus store={props.store} nav={props.nav} workflow={w} capped={false} agent={name()} />}</For>
          <Show when={props.status.held.length}>
            <span>{props.status.held.length} held back{" "}
              <Button variant="link" size="sm" tone="quiet" aria-expanded={showHeld()} aria-label={`${showHeld() ? "Hide" : "Show"} the sets held back from ${name()}`} onClick={() => setShowHeld(!showHeld())}>{showHeld() ? "Hide" : "Show"}</Button>
            </span>
          </Show>
        </span>
      </p>
      <Show when={showHeld() && props.status.held.length}><ul class="needs-rows"><For each={props.status.held.map(heldKey)}>{props.row}</For></ul></Show>
    </div>
  );
}

// A workflow paused after 3 failed runs (Resume turns it back on), or one
// the member's monthly token or daily run limit stopped, which goes once
// one of its runs goes ahead. "Why?" shows its last error on a line of
// its own, which touch and keyboard reach where a tooltip doesn't.
function WorkflowStatus(props: { store: Store; nav: Nav; workflow: PausedWorkflow; capped: boolean; agent?: string }) {
  const [busy, setBusy] = createSignal(false);
  const [why, setWhy] = createSignal(false);
  const errorId = createUniqueId();
  const fix = () => fixOf(props.workflow, props.workflow.id);
  const whose = () => props.agent || props.workflow.workflow_name;
  const resume = async () => {
    setBusy(true);
    try {
      if (await attempt(() => props.store.api.updateWorkflow(props.workflow.id, { enabled: true }))) dropPaused(props.workflow.id);
    } finally { setBusy(false); }
  };
  const runs = () => props.nav.go(`workflows?workflow=${props.workflow.id}`);
  const whyLink = () => (
    <Show when={props.workflow.error}>{" "}
      <Button variant="link" size="sm" tone="quiet" aria-expanded={why()} aria-controls={why() ? errorId : undefined} aria-label={`Why ${whose()} stopped`} onClick={() => setWhy(!why())}>Why?</Button>
    </Show>
  );
  return <>
    <Show when={props.capped} fallback={
      <span>Paused after 3 failed runs{" "}
        <Button variant="link" size="sm" tone="quiet" disabled={busy()} aria-label={`Resume ${whose()}`} onClick={resume}>Resume</Button>{" "}
        <Button variant="link" size="sm" tone="quiet" aria-label={`Runs of ${whose()}`} onClick={runs}>Runs</Button>
        {whyLink()}
      </span>
    }>
      <span>Stopped at the AI limit{" "}
        <Button variant="link" size="sm" tone="quiet" aria-label={`Limits for ${whose()}`} onClick={() => props.nav.go("settings/ai")}>Limits</Button>
        {whyLink()}
      </span>
    </Show>
    <Show when={why() && props.workflow.error}>{(error) => (
      <span class="needs-status-error" id={errorId}>
        {fix() || props.capped ? withoutPage(causeOf(error())) : causeOf(error())}
        <Show when={fix()}>{(page) => <>{" "}<Button variant="link" size="sm" tone="quiet" onClick={() => props.nav.go(page().href.slice(2))}>{page().label}</Button></>}</Show>
      </span>
    )}</Show>
  </>;
}

// A folded card is the same card, cut under its title, and one button. What is
// in it stays as it was.
function foldCard(card: HTMLElement, on: boolean) {
  if (!on && !card.hasAttribute("data-folded")) return;
  for (const part of card.children) part.toggleAttribute("inert", on);
  card.toggleAttribute("data-folded", on);
  card.tabIndex = on ? 0 : -1;
  if (on) {
    card.scrollTop = 0;
    card.setAttribute("role", "button");
    card.setAttribute("aria-expanded", "false");
    if (!card.matches("[aria-label], [aria-labelledby]")) { card.dataset.labelled = ""; card.setAttribute("aria-label", titleText(card)); }
    card.style.setProperty("--fold", `${titleEnd(card)}px`);
    return;
  }
  for (const name of ["role", "aria-expanded", ...(card.hasAttribute("data-labelled") ? ["aria-label", "data-labelled"] : [])]) card.removeAttribute(name);
}
// The height of a card that ends under its title. One in a row has the same
// space under it as over it.
function titleEnd(card: HTMLElement) {
  const title = titleIn(card), { top } = card.getBoundingClientRect(), at = title?.getBoundingClientRect();
  if (!title || !at) return card.offsetHeight;
  const detail = title.querySelector(".needs-detail, .needs-open-note"), { paddingBottom, borderBottomWidth } = getComputedStyle(card);
  const under = card.matches(".needs-small") ? at.top - top : (parseFloat(paddingBottom) || 0) + (parseFloat(borderBottomWidth) || 0);
  return (detail ? detail.getBoundingClientRect().top : at.bottom) - top + card.scrollTop + under;
}

// Marks a card's element with its key.
const keyed = (key: string) => (card: HTMLElement) => { card.dataset.card = key; };

function Stuck(props: { store: Store; nav: Nav; item: Parameters<typeof StuckCard>[0]["item"] }) {
  const needs = useNeeds();
  const key = cardKey.stuck(props.item);
  return <StuckCard store={props.store} item={props.item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} ref={keyed(key)} primary={!needs.compact()} done={needs.decided(key)} />;
}

function FollowUp(props: { store: Store; nav: Nav; item: Parameters<typeof FollowUpCard>[0]["item"] }) {
  const needs = useNeeds();
  const key = cardKey.followUp(props.item);
  return <FollowUpCard store={props.store} item={props.item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} ref={keyed(key)} primary={!needs.compact()} done={needs.decided(key)} />;
}

const focusCard = (card: HTMLElement) => {
  card.focus({ preventScroll: true });
  card.scrollIntoView?.({ block: "nearest" });
  flash(card);
};

// A message to another person, sent from this card only.
function Reply(props: { store: Store; nav: Nav; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const action = props.store.ai.actions.get(props.id)!;
  const key = cardKey.changes([action]);
  const { service, draft } = action.reply!;
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [action.id], () => focusCard(card()!));
  return (
    <Suspense>
      <ReplyCard store={props.store} action={action} project={<ProjectLine name={projectOfSet(store(), [action])} />} away={needs.hidden()} primary={!needs.compact()} from={sourceOf(action)} ref={(el) => { keyed(key)(el); setCard(el); }} go={(route) => props.nav.go(route)}
        dismiss={(title) => void needs.dismissSet([action], title)}
        sent={(text, url, undo) => needs.say({ of: key, text, ...(undo && { undo }), ...(url && { out: { label: `${draft ? "Open" : "Edit or delete"} in ${service}`, url } }) })} />
    </Suspense>
  );
}

// Focuses `el` when the card it stands for took the focus with it, also after
// the app's focus watcher chose the page's heading.
const take = (el: HTMLElement) => queueMicrotask(() => {
  const at = document.activeElement;
  if (!at || at === document.body || at.matches("h1")) el.focus();
});

// What was last decided, with Undo where it can be taken back.
function DecidedLine(props: { line: Line }) {
  const needs = useNeeds();
  const id = createUniqueId();
  return (
    <p class="needs-done" aria-live="polite">
      <span id={id}>{props.line.text}
        <Show when={props.line.link}>{(link) => <>{" "}<Button variant="link" size="sm" ref={take} onClick={link().go}>{link().label}</Button></>}</Show>
      </span>
      <Show when={props.line.out}>{(out) => <Button as="a" ref={take} variant="link" size="sm" tone="quiet" href={out().url} target="_blank" rel="noopener noreferrer">{out().label}</Button>}</Show>
      <Show when={props.line.undo && props.line.undoes?.() !== false}><Button ref={take} variant="link" size="sm" tone="quiet" aria-describedby={id} onClick={(e: MouseEvent) => void needs.undo(props.line, e.detail === 0)}>Undo</Button></Show>
      <Show when={props.line.off}>{(off) => <Button variant="link" size="sm" tone="quiet" onClick={() => needs.turnOff(props.line)}>{off().label}</Button>}</Show>
    </p>
  );
}

// The Reviewer's line under a card: whose change it put in this set, or,
// when it may not hold, what it found.
function reviewLine(actions: AiAction[]): string | null {
  const merged = actions.find((a) => a.review?.held && a.review.kind === "merged");
  if (merged?.review) return `Includes ${merged.agent?.name ?? "another agent"}'s change.`;
  const own = actions[0]?.review;
  return own && !own.held ? `Reviewer: ${own.reason}` : null;
}

// One run's proposed changes, decided together: what changes, the rows,
// one row of actions, then the Reviewer's line.
function ProposalCard(props: { store: Store; nav: Nav; actions: AiAction[] }) {
  const store = useStore(props.store);
  const now = useNow();
  const needs = useNeeds();
  const key = untrack(() => cardKey.changes(props.actions));
  const [why, setWhy] = createSignal(false);
  const review = () => reviewLine(props.actions);
  const [returning, setReturning] = createSignal(false);
  // The set merged into this card, which Restore separates.
  const held = () => props.actions.filter((a) => a.review?.held && a.review.receipt_id);
  const back = async () => {
    setReturning(true);
    try { await attempt(() => putBack(props.store, held())); } finally { setReturning(false); }
  };
  // A sync makes every change anew. One that is the same keeps its row, and
  // with it the focus.
  const actions = createMemo((was: AiAction[]) => (store(), props.actions.map((a) => {
    const now = props.store.ai.latest(a);
    const old = was.find((o) => o.id === a.id);
    return old && old !== now && JSON.stringify(old) === JSON.stringify(now) ? old : now;
  })), []);
  const first = () => props.actions[0];
  // The record of one change is the card's title, over its value and where it
  // comes from.
  const before = eventBefore(props.store, () => (props.actions.length === 1 ? actions()[0] : undefined));
  const words = createMemo(() => (props.actions.length === 1 ? setWords(store(), actions(), before()) : undefined));
  const title = () => words()?.name ?? setTitle(props.store, actions());
  const burst = () => !!first().burst_id;
  const asks = () => askedLine(first());
  const alone = () => props.actions.length === 1 && !burst();
  // An offer says why itself.
  const [card, setCard] = createSignal<HTMLElement>();
  const place = createPlace(CARD, card, () => actions().filter((a) => a.status === "proposed").map((a) => a.id), () => focusCard(card()!));
  // Those that their record's own row on this screen decides are links to it.
  const there = createMemo(() => actions().filter((a) => a.status === "proposed" && place.elsewhere(a.id)));
  const here = createMemo(() => (there().length ? actions().filter((a) => !there().includes(a)) : actions()));
  const explains = () => !first().booking && !isOffer(first());
  // Loaded only on "Why?".
  const [run, { refetch }] = createResource(() => (explains() && why() ? first().run_id : null), (id) => props.store.api.aiRunStatus(id).catch(() => undefined));
  const failed = () => why() && !run.loading && !run();
  const wrote = () => !run.loading && !run()?.reply && !first().workflow_name && !!run()?.prompt;
  const reason = () => {
    if (run.loading) return "";
    if (failed()) return "Couldn't load this. Try again.";
    if (run()?.reply) return run()!.reply;
    if (first().workflow_name) return `The workflow ${first().workflow_name} proposed these.`;
    return wrote() ? `You wrote: “${run()!.prompt}”` : "The message for this change isn't kept.";
  };
  const [busy, setBusy] = createSignal(false);
  const bulkKey = `needs:${key}`;
  const decide = async (list: AiAction[], verb: BulkVerb) => {
    // The buttons go while the request runs, so the card has their focus.
    const at = document.activeElement;
    const card = at?.closest<HTMLElement>("[data-need]");
    card?.focus({ preventScroll: true });
    setBusy(true);
    try {
      if (verb === "reject") await needs.dismissSet(list, there().length ? setTitle(props.store, list) : title());
      else await needs.accept(bulkKey, list);
    } finally {
      setBusy(false);
      if (card && card !== at && document.activeElement === card) {
        (card.querySelector<HTMLElement>(".accept:enabled") ?? card.querySelector<HTMLElement>(".uc-tick"))?.focus({ preventScroll: true });
      }
    }
  };
  // An outside agent's suggestion says all it would write: the member has no
  // conversation that it follows from.
  // Nor has a change that a nightly look at the notes suggests.
  const told = (a: AiAction) => !!a.memory || !!a.collection || !a.run_id && !!a.client && (hasDetails(a, props.store) || !!heldReason(a));
  // Its row can say which project it goes to.
  const project = () => (actions().some((a) => told(a) && a.arguments?.project_id) ? undefined : projectOfSet(store(), actions()));
  const mixed = createMemo(() => actions().some((a) => acceptVerb(a) !== "Add"));
  // What goes to another service is read here before it is accepted.
  const sent = (a: AiAction) => a.remote && hasDetails(a, props.store);
  const refused = (a: AiAction) => (store(), props.store.ai.bulks.get(bulkKey)?.failed.find((f) => f.action.id === a.id)?.error);
  // One plain change is its own title; a booking's message or a tuning's
  // instructions still show under it.
  const rows = () => here().length > 1 || (there().length > 0 && here().length > 0) || burst() || !!refused(first()) || !!first().booking || ["workflows_tune", "notes_add_results", TOOL_OFFER].includes(first().tool) || told(actions()[0]) || sent(actions()[0]) || !!first().source || timePassed(props.store, actions()[0], now());
  const whyLink = () => (
    <Show when={explains()}>
      <Show when={first().run_id}>
        <Button variant="link" size="sm" tone="quiet" aria-expanded={why()} onClick={() => (failed() ? void refetch() : setWhy(!why()))}>Why?</Button>
      </Show>
      <button type="button" hidden data-key="e" onClick={() => props.nav.ai?.()} />
    </Show>
  );
  return (
    <section class="needs-card needs-set" data-need data-named={words() ? "" : undefined} data-asks={asks() ? "" : undefined} tabindex="-1" aria-busy={busy()} ref={(el) => { keyed(key)(el); setCard(el); }}>
      <Show when={first().booking}>{(from) => <p class="needs-from">{from()}</p>}</Show>
      <ChangeSet label={cardTitle(store(), actions(), before())} results={props.actions.length > 1 || burst()}
        under={<><Show when={words()}>{(now) => <SetValue words={now()} />}</Show><ProjectLine name={words() && says(words()!, project()) ? undefined : project()} /><Show when={!burst() && !first().booking}><p class="needs-from">From {sourceOf(first())}</p></Show></>} arrivals={burst() ? "unticked" : undefined} refused={refused} actions={here()} leads={there().length ? <Leads place={place} actions={there()} /> : undefined} busy={busy()} decide={decide} layout="foot" ticks="quiet" kept={needs.ticks(key)} primary={!needs.compact()} list={rows()} trailing={whyLink()} passed={(a, at) => timePassed(store(), a, at)}
        verbs={asks() ? { accept: first().tool === "facts_end" ? "Not any more" : "Remove", dismiss: "Keep", dismissFirst: true } : first().tool === TOOL_OFFER ? { accept: "Always allow", dismiss: "Keep asking" } : isResults(props.actions) ? { accept: "Add to canvas", dismiss: "Discard" } : undefined} buttonsFirst={isResults(props.actions)}
        status={<Show when={why()}>
          <p class="needs-why" classList={{ clamp: wrote() }}>{reason()}</p>
        </Show>}
        item={(a, tick) => {
          const about = () => <>
            <SourceLine store={props.store} source={a.source} open />
            <Show when={refused(a)}>{(why) => <span class="wait-reason">{why()}</span>}</Show>
            <Show when={told(a) || sent(a)}><div class="ai-args"><ActionArgs store={props.store} action={a} named={!alone() || !!words()} /></div></Show>
            <Show when={first().booking && bookingMessage(a)}>{(text) => <VisitorMessage text={text()} />}</Show>
            <Show when={a.tool === TOOL_OFFER}><p class="needs-why">{acceptedLast(a)}</p></Show>
            <Show when={a.tool === "workflows_tune"}>
              <Show when={tuning(a)}>{(t) => <p class="needs-why">{t().reason}</p>}</Show>
              <InstructionsDiff before={String(a.arguments.before ?? "")} after={String(a.arguments.instructions ?? "")} />
            </Show>
            <Show when={a.tool === "notes_add_results"}><Suspense><BrowserResults cards={resultCards(a)} /></Suspense></Show>
          </>;
          return props.actions.length > 1 || burst()
            ? <ChangeRow store={props.store} action={a} tick={tick} mixed={mixed()} above={project() ? ["project_id"] : undefined} marked={false} class="needs-change">{about()}</ChangeRow>
            : <li class="needs-change" data-status={a.status}><span class="needs-change-text">
              <TimePassed store={props.store} action={a} />
              <Show when={told(a) && heldReason(a)}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
              {about()}
            </span></li>;
        }} />
      <Show when={review()}>{(line) => (
        <p class="needs-review">
          {line()}{" "}
          <Show when={held().length}>
            <Button variant="link" size="sm" tone="quiet" disabled={returning()} onClick={back}>Restore</Button>
          </Show>
        </p>
      )}</Show>
    </section>
  );
}

// The value that one change leaves, with what it takes the place of.
const SetValue = (props: { words: Words }) => (
  <Show when={props.words.state || props.words.note}>
    <p class="uc-result-state needs-value"><Show when={props.words.state}><b>{props.words.state}</b></Show><For each={props.words.was}>{(was) => <>{" "}<span class="sr-only">instead of </span><s>{was}</s></>}</For>{props.words.note}</p>
  </Show>
);
// Whether its value names the project already.
const says = (words: Words, project: string | undefined) => !!project && `${words.state ?? ""} ${words.note ?? ""}`.split(", ").some((part) => part.trim() === project || part.trim() === `Project ${project}`);

// A set the Reviewer held back: what it would change, why it was held, and
// Restore, which makes it a card that waits.
function HeldCard(props: { store: Store; set: AiAction[] }) {
  const store = useStore(props.store);
  const words = createMemo(() => (props.set.length === 1 ? setWords(store(), props.set) : undefined));
  const [returning, setReturning] = createSignal(false);
  const back = async () => {
    setReturning(true);
    try { await attempt(() => putBack(props.store, props.set)); } finally { setReturning(false); }
  };
  return (
    <section class="needs-card" data-need tabindex="-1" aria-busy={returning()} ref={keyed(heldKey(props.set))}>
      <p class="needs-from">{sourceOf(props.set[0])}</p>
      <p class="needs-question">{cardTitle(store(), props.set)}</p>
      <Show when={words()}>{(now) => <SetValue words={now()} />}</Show>
      <ProjectLine name={projectOfSet(store(), props.set)} />
      <Show when={props.set.length > 1}><ResultList><For each={props.set}>{(a) => <ChangeRow store={props.store} action={a} mixed above={projectOfSet(store(), props.set) ? ["project_id"] : undefined} marked={false} class="needs-change" />}</For></ResultList></Show>
      <p class="needs-why">Held back{props.set[0].review?.reason ? `: ${props.set[0].review.reason}` : ""}</p>
      <div class="needs-actions"><Button size="sm" data-key="a" disabled={returning()} onClick={back}>Restore</Button></div>
    </section>
  );
}

function TalkRows(props: { store: Store; actions: AiAction[] }) {
  const store = useStore(props.store);
  const shown = () => (store(), props.actions.map((a) => props.store.ai.latest(a)).filter((a) => a.status === "proposed"));
  return <For each={shown()}>{(a, i) => <TalkRow store={props.store} action={a} first={i() === 0} />}</For>;
}

function TalkRow(props: { store: Store; action: AiAction; first: boolean }) {
  const needs = useNeeds();
  const [card, setCard] = createSignal<HTMLElement>();
  const place = createPlace(CARD, card, () => [props.action.id], () => focusCard(card()!));
  return (
    <div class="needs-card needs-small" data-need tabindex="-1" ref={(el) => { keyed(cardKey.changes([props.action]))(el); setCard(el); }}>
      <span class="needs-text">{summaryText(props.action)}<SourceLine store={props.store} source={props.action.source} open /></span>
      <Show when={!place.elsewhere(props.action.id)} fallback={<Leads place={place} actions={[props.action]} />}>
      <Button variant={props.first && !needs.compact() ? "default" : "outline"} size="sm" data-key="a" onClick={() => void needs.accept(`needs:${props.action.id}`, [props.action])}>Add</Button>
      <Dismiss label={summaryText(props.action)} onClick={() => void needs.dismissSet([props.action], summaryText(props.action))} />
      </Show>
    </div>
  );
}

// The plain ✕ that dismisses one row.
function Dismiss(props: { label: string; onClick: () => void; children?: JSX.Element }) {
  return <IconButton label={`Dismiss ${props.label}`} size="sm" class="needs-x" data-key="d" onClick={props.onClick}><X size={16} aria-hidden="true" /></IconButton>;
}

// The message a booking page's visitor wrote, which the request keeps as
// the quoted lines that end the event's description.
function bookingMessage(action: AiAction): string | null {
  const description = action.arguments?.description;
  if (typeof description !== "string") return null;
  const lines = description.replace(/\n+$/, "").split("\n");
  let start = lines.length;
  while (start > 0 && lines[start - 1].startsWith("> ")) start--;
  const quoted = lines.slice(start).map((line) => line.slice(2));
  return start > 0 && lines[start - 1] === "" && quoted.join("").trim() ? quoted.join("\n") : null;
}

// Outside text, so shown as text only: two lines, the rest on More.
function VisitorMessage(props: { text: string }) {
  const [open, setOpen] = createSignal(false);
  const [long, setLong] = createSignal(false);
  let line!: HTMLSpanElement;
  onMount(() => setLong(line.scrollHeight > line.clientHeight + 1));
  return (
    <span class="needs-message" data-untrusted="true">
      <span ref={line} class="needs-message-text" data-open={open() ? "true" : undefined}>{props.text}</span>
      <Show when={long() || open()}>
        <Button variant="link" size="sm" tone="quiet" class="h-auto p-0" aria-expanded={open()} onClick={() => setOpen(!open())}>{open() ? "Less" : "More"}</Button>
      </Show>
    </span>
  );
}

const openAbout = (store: Store, nav: Pick<Nav, "go">, about: AskedAbout) => attempt(async () => (await import("../about_you")).openAbout(store, nav, about));

// The text with the first `name` in it as a link.
function Named(props: { text: string; name: string; open: () => void }) {
  const at = () => props.text.indexOf(props.name);
  return <Show when={at() >= 0} fallback={props.text}>{props.text.slice(0, at())}<Button variant="link" onClick={props.open}>{props.name}</Button>{props.text.slice(at() + props.name.length)}</Show>;
}

// A question the AI asked, with its suggested answers as buttons. A typed
// answer goes in Today's box: on the page that shows under the card, and
// beside the timeline Reply turns it to the question.
function Asked(props: { store: Store; question: RemoteQuestion; go: Pick<Nav, "go">; open: () => void }) {
  const needs = useNeeds();
  const seen = useStore(props.store);
  const { store, question: q } = untrack(() => ({ store: props.store, question: props.question }));
  const { id, question: { text: title, options, about } } = q;
  const key = laterKey.question(id);
  const reply = replyTo(store, q);
  const [busy, setBusy] = reply.busy;
  const gone = createMemo(() => (seen(), reply.gone()));
  // The box says it while it is turned to the question.
  const said = () => trayAnswering()?.id === id;
  const questionId = createUniqueId();
  const send = async (text: string) => {
    setBusy(true);
    const decided = needs.decided(key);
    try {
      let done!: Answered;
      if (!await attempt(async () => { done = await answerQuestion(store, q, text); })) return;
      if (done !== true && "why" in done) return reply.full(done);
      reply.done(text.trim());
      done === true ? decided(`Answered ${quoteTitle(title)}`) : decided((done as Saved).text, (done as Saved).undo);
    } finally { setBusy(false); }
  };
  const dismiss = () => {
    if (trayReplying(store)?.to.id === id) stopReplying(store);
    needs.dismissLater(key, `Dismissed ${quoteTitle(title)}`, async () => { await dismissQuestion(store, id); reply.drop(); dropReply(store, id); });
  };
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [questionKey(id)], () => setCardToShow(key));
  return (
    <section class="needs-card" data-need data-question={id} tabindex="-1" aria-busy={busy()} aria-labelledby={questionId} ref={(el) => { setCard(el); keyed(key)(el); }}>
      <p class="needs-from">{askerOf(q)} asks</p>
      <p class="needs-question" id={questionId}><Show when={about?.title ? about : null} fallback={title}>{(about) => <Named text={title} name={about().title} open={() => openAbout(store, props.go, about())} />}</Show></p>
      <ProjectLine name={about?.ref.startsWith("aquamarine/task-") ? projectOfTask(seen(), about.ref.slice(16)) : undefined} />
      <Show when={about?.title && !title.includes(about.title)}><p class="needs-why"><Button variant="link" onClick={() => openAbout(store, props.go, about!)}>About {about!.title}</Button></p></Show>
      <Show when={about?.shared}><p class="needs-why">Everyone here can read your answer.</p></Show>
      <Show when={!said() && gone()}>{(why) => <p class="needs-why" role="alert">{why()}</p>}</Show>
      <Show when={!said() && !gone() && reply.unsaved()}>{(full) => <p class="needs-why" role="alert">Not saved. {full().why}<Show when={full().page}>{(page) => <>{" "}<Button variant="link" onClick={() => props.go.go(`page/${page()}`)}>Open it</Button></>}</Show></p>}</Show>
      <Show when={!gone() && options?.length}><Choices label={title} disabled={busy()} of={options.map((option, i) => ({ label: option, run: () => void send(option), key: i ? undefined : "a" }))} /></Show>
      <div class="needs-actions">
        <Show when={!gone()} fallback={<Button variant="outline" size="sm" onClick={() => { reply.drop(); dropRemoteQuestion(id); }}>Discard</Button>}>
          <Button variant="ghost" size="sm" data-key="e" hidden={!needs.compact()} onClick={props.open}>Reply</Button>
          <Button variant="ghost" size="sm" disabled={busy()} data-key="d" aria-describedby={questionId} onClick={dismiss}>Dismiss</Button>
        </Show>
      </div>
    </section>
  );
}

// What the app asks by itself.
function AskedItself(props: { store: Store; question: RemoteQuestion; open: () => void }) {
  const needs = useNeeds();
  const { store, question: q } = untrack(() => ({ store: props.store, question: props.question }));
  const key = laterKey.question(q.id);
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [questionKey(q.id)], () => setCardToShow(key));
  return <MomentCard store={store} question={q} primary={!needs.compact()} reply={props.open} decided={() => needs.decided(key)} ref={(el) => { keyed(key)(el); setCard(el); }} />;
}

// A question that an outside agent asked in a channel: the card that its thread
// has, with a link to the thread.
function AskedInChannel(props: { store: Store; question: RemoteQuestion; go: Pick<Nav, "go">; open: () => void }) {
  const needs = useNeeds();
  const seen = useStore(props.store);
  const { store, question: q } = untrack(() => ({ store: props.store, question: props.question }));
  const { id } = q;
  const key = laterKey.question(id);
  const channels = channelsOf(store);
  const question = () => channels.question(id) ?? q.channel_question!;
  const reply = replyTo(store, q);
  const [, setBusy] = reply.busy;
  const gone = createMemo(() => (seen(), reply.gone()));
  const answer = async (to: ChannelReply, anyway?: string) => {
    const decided = needs.decided(key);
    // The words as they are now, when they were sent before the task changed.
    if ("text" in to) to = { text: reply.words[0]().trim() || to.text };
    setBusy(true);
    try {
      const { text, undo, undoes } = await answerInChannel(store, q, to, anyway);
      if (!("dismiss" in to)) {
        reply.done("text" in to ? to.text : "");
        return decided(text, undo, undoes);
      }
      // Dismiss deletes what was typed, and its Undo has it again.
      const typed = reply.words[0]();
      reply.drop();
      decided(text, async () => { await undo(); if (typed.trim()) replyTo(store, q).words[1](typed); }, undoes);
    } catch (e) {
      // The card says why, but for one that went and has no words.
      if (question().state !== "waiting" && !hasWords(id)) notice({ kind: "failed", text: (e as Error).message });
    } finally { setBusy(false); }
  };
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [questionKey(id)], () => setCardToShow(key));
  const where = () => {
    const { channel, task } = question();
    const name = channel === GENERAL ? "General" : seen().projects.get(channel)?.name ?? "Channel";
    return task?.title ? `${task.title} in ${name}` : name;
  };
  return (
    <QuestionCard store={store} channels={channels} question={question()} inThread={false} onReply={props.open} need={{
      ref: (el) => { keyed(key)(el); setCard(el); },
      where: <p class="ask-where"><Button variant="link" tone="quiet" onClick={() => props.go.go(`channels/${question().channel}/thread/${question().thread ?? id}`)}>{where()}</Button></p>,
      gone, discard: () => { reply.drop(); dropRemoteQuestion(id); },
      said: () => trayAnswering()?.id === id, boxed: () => !needs.compact(), show: () => showCard(key), answer
    }} />
  );
}

// A channel's plans or its finished work: the card that the channel has.
function OfChannel(props: { store: Store; nav: Nav; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const channels = channelsOf(props.store);
  const find = () => (store(), channelNeeds(props.store).find((n) => cardKey.channel(n) === props.id));
  const first = untrack(find)!;
  // Empty once nothing of it waits, while words are still typed in it.
  const now = createMemo<ChannelNeed>((was) => find() ?? { ...was, ...(was.plans && { plans: [] }), ...(was.checks && { checks: [] }) }, first);
  const items = createMemo(() => [
    ...(now().plans ?? []).flatMap((p) => { const q = channels.question(p.id) ?? p; return q.state === "waiting" ? [planItem(q)] : []; }),
    ...(now().checks ?? []).map(workItem)
  ]);
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => cardIds(items()), () => setCardToShow(props.id));
  return (
    <WaitingCard store={props.store} nav={props.nav} channels={channels} kind={first.plans ? "plans" : "check"} channel={first.channel} items={items()} onThread={(id) => props.nav.go(`channels/${first.channel}/thread/${id}`)} need={{
      ref: (el) => { keyed(props.id)(el); setCard(el); },
      get where() { return first.channel === GENERAL ? "General" : store().projects.get(first.channel)?.name ?? "Channel"; },
      get primary() { return !needs.compact(); },
      show: () => showCard(props.id),
      done: ({ text, undo, undoes }) => needs.decided(props.id)(text, undo, undoes)
    }} />
  );
}

// What an outside agent asks more access for, in one card.
function OfAgent(props: { store: Store; nav: Nav; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const find = () => (store(), accessNeeds(props.store).find((n) => cardKey.access(n) === props.id));
  const need = createMemo((was: AccessNeed) => find() ?? was, untrack(find)!);
  const settings = () => { void import("./access_card").then((m) => m.openAccessSettings(props.nav, need().access.session_id)); };
  return (
    <Suspense fallback={<section class="needs-card" data-need tabindex="-1" ref={keyed(props.id)} />}>
      <AccessCard store={props.store} card={need().access} need={{
        nav: props.nav,
        ref: keyed(props.id),
        show: () => setCardToShow(props.id),
        done: (text, undo) => needs.say({ of: props.id, text, undo, ...(!need().access.requests[0]?.items && { link: { label: "Access settings", go: settings } }) })
      }} />
    </Suspense>
  );
}

// A browser task that waits. It is answered in the browser's own Task tab,
// so the card only opens the task.
function BrowserAsk(props: { store: Store; nav: Nav; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const find = () => (store(), browserNeeds(props.store).find((b) => b.id === props.id));
  const item = createMemo((was: BrowserNeed) => find() ?? was, untrack(find)!);
  const title = () => item().browser.title || "Browser task";
  return (
    <section class="needs-card" data-need tabindex="-1" ref={keyed(cardKey.browser({ id: props.id }))}>
      <p class="needs-from">{title()}</p>
      <For each={item().browser.waiting}>{(ask) => <p class="needs-question" data-untrusted="true">{askText(ask)}</p>}</For>
      <p class="needs-why">{stateLine(item().browser)}</p>
      <div class="needs-actions">
        <Button variant={needs.compact() ? "outline" : "default"} size="sm" data-key="a" onClick={() => void attempt(async () => { void (await import("./browser_task")).showBrowserTask(props.store, props.nav, props.id, title()); })}>Open task</Button>
      </div>
    </section>
  );
}

const Sheet = lazy(() => import("./answer_sheet").then((m) => ({ default: m.Sheet })));

// A sheet with parts that are still open. On the page the card is the sheet.
// Beside the timeline it leads to the one in the note, or else to that card.
function SheetAsk(props: { store: Store; nav: Nav; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const key = cardKey.sheet({ id: props.id });
  const find = () => (store(), sheetNeeds(props.store).find((s) => s.id === props.id));
  const item = createMemo((was: SheetNeed) => find() ?? was, untrack(find)!);
  const held = () => [...props.store.ai.threads.flatMap((t) => t.runs), ...[...props.store.captureChat.restored, ...props.store.captureChat.messages].flatMap((m) => m.run ?? [])].find((run) => run.id === props.id);
  const [run, { refetch }] = createResource(() => !needs.compact(), () => untrack(held) ?? props.store.api.aiRunStatus(props.id).catch(() => null));
  const open = (e: MouseEvent) => {
    const spot = holderOf(key);
    if (!spot) return showCard(key);
    spot.el.scrollIntoView?.({ block: "nearest" });
    flash(spot.el);
    void import("./answer_sheet").then((m) => m.comeTo(spot.el as HTMLElement, e.detail === 0));
  };
  const dismiss = () => needs.dismissLater(key, `Dismissed ${quoteTitle(item().title)}`, async () => { props.store.pressSheet(props.id, { id: crypto.randomUUID(), dismissed: true }); });
  // Its last part was filled here, so the next card takes its place.
  const filled = (undo: () => void) => needs.decided(key)(`Answered ${quoteTitle(item().title)}`, async () => undo());
  return (
    <section class="needs-card" data-need tabindex="-1" aria-label={item().title} ref={keyed(key)}>
      <Show when={!needs.compact()} fallback={<>
        <p class="needs-question" data-untrusted="true">{item().title}</p>
        <ProjectLine name={store().projects.get(item().project_id ?? "")?.name} />
        <p class="needs-why" data-untrusted="true">{item().questions.join(" ")}</p>
      </>}>
        <Show when={run()} fallback={<Show when={!run.loading}><p class="needs-why">Couldn't load this. <Button variant="link" size="sm" onClick={() => void refetch()}>Try again</Button></p></Show>}>{(run) => <Suspense><Sheet store={props.store} nav={props.nav} run={run()} filled={filled} /></Suspense>}</Show>
      </Show>
      <div class="needs-actions">
        <Show when={needs.compact()}><Button variant="outline" size="sm" data-key="a" onClick={open}>Answer</Button></Show>
        <Button variant="ghost" size="sm" data-key="d" onClick={dismiss}>Dismiss</Button>
      </div>
    </section>
  );
}

// An extension's question, answered in Today's box as the AI's are.
function Offer(props: { store: Store; id: string }) {
  const needs = useNeeds();
  const store = useStore(props.store);
  const host = () => hostFor(props.store) as ExtensionHost;
  const find = () => (store(), offersOf(props.store).find((o) => laterKey.offer(o) === props.id));
  const offer = createMemo((was: ReturnType<typeof offersOf>[number]) => find() ?? was, untrack(find)!);
  const drop = () => { todayDraft(props.store)().answers.delete(props.id); };
  const notNow = () => needs.dismissLater(props.id, `Dismissed ${quoteTitle(offer().text)}`, async () => { drop(); host().trayNotNow(offer().extensionId, offer().id, todayOf(props.store)); });
  const answer = () => {
    if (needs.compact()) setTrayAnswering({ extensionId: offer().extensionId, id: offer().id });
    needs.focusBox();
  };
  return (
    <section class="needs-card needs-small" data-need tabindex="-1" data-extension={offer().extensionId} ref={keyed(props.id)}>
      <span class="needs-text"><span class="needs-from">{offer().extensionName} asks</span> {offer().text}</span>
      <Show when={!offer().gone} fallback={<Button variant="outline" size="sm" onClick={() => { drop(); props.store.changed(); }}>Discard</Button>}>
        <Button variant="outline" size="sm" data-key="a" hidden={!needs.compact()} onClick={answer}>Answer</Button>
        <IconButton label="Not now" size="sm" class="needs-x" data-key="d" onClick={notNow}><X size={16} aria-hidden="true" /></IconButton>
        <MoreMenu label={`${offer().extensionName} questions`} actions={[{ label: "Stop asking", run: () => { drop(); host().trayStop(offer().extensionId); } }]} />
      </Show>
    </section>
  );
}

// A small suggestion: what it is, the words it came from, and one button.
interface SmallCard<T> {
  label: (item: T) => string;
  detail: (item: T) => string;
  // Opens what the detail names, when there is something to open.
  open?: (item: T) => (() => void) | undefined;
  // What the line says once it is added; without it `add` tells that itself.
  done?: (item: T) => string;
  add: (item: T) => Promise<unknown>;
  dismiss: (item: T) => Promise<unknown>;
  undo?: (item: T) => Promise<unknown>;
  // The button when it is not Add.
  action?: string;
  // The kind that dismissals of it count for.
  kind?: (item: T) => PolicyKind;
  // The menu to add or dismiss every one of its kind: `items` that wait, and
  // whether one was `made`.
  all?: { title: string; past: string; many: string; keyOf: (item: T) => string; items: () => T[]; made: (item: T) => boolean };
}
function Small<T>(props: { card: string; find: () => T | undefined; from: string } & SmallCard<T>) {
  const needs = useNeeds();
  const item = createMemo((was: T) => props.find() ?? was, untrack(props.find)!);
  const label = () => props.label(item()), detail = () => props.detail(item()), action = () => props.action ?? "Add";
  const add = async () => {
    // What it was called is read now, as the item is gone after Undo.
    const { undo } = props, now = item(), done = props.done?.(now), said = needs.decided(props.card);
    if (await attempt(() => props.add(now)) && done) said(done, undo && (() => undo(now)));
  };
  // Every one that waits of a kind that has `all`, this one too.
  const waiting = () => props.all?.items().filter((i) => !laterDismissed().has(props.all!.keyOf(i))) ?? [];
  const addAll = async () => {
    const { undo } = props, { past, many, made } = props.all!, all = waiting(), said = needs.decided(props.card);
    await attempt(async () => { for (const one of all) await props.add(one); });
    // Also when one of them failed.
    const added = all.filter(made);
    if (!added.length) return;
    said(added.length === 1 ? props.done!(added[0]!) : `${past} ${added.length} ${many}`, undo && (async () => {
      let undone = true;
      for (const one of added) if (await undo(one) === false) undone = false;
      return undone;
    }));
  };
  const kinds = (items: T[]) => (props.kind ? items.map(props.kind) : []);
  const dismissAll = () => {
    const { many, keyOf } = props.all!, all = waiting();
    // Started together: a switch of workspace stops what hasn't started.
    needs.dismissLater(props.card, `Dismissed ${all.length} ${many}`, () => Promise.all(all.map((one) => props.dismiss(one))), all.map(keyOf), kinds(all));
  };
  return (
    <section class="needs-card needs-small" data-need tabindex="-1" aria-label={label()} ref={keyed(props.card)}>
      <p class="needs-from">{props.from}</p>
      <span class="needs-text">
        {label()}
        <Show when={detail() && detail().trim().toLowerCase() !== label().toLowerCase()}>
          <Show when={props.open?.(item())} fallback={<span class="needs-detail">{detail()}</span>}>{(open) => (
            <Button variant="link" size="sm" tone="quiet" class="needs-open-note" aria-label={`${detail()}, open the note`} onClick={() => open()()}>{detail()}</Button>
          )}</Show>
        </Show>
      </span>
      <Button variant={needs.compact() ? "outline" : "default"} size="sm" data-key="a" aria-label={`${action()} ${label()}`} onClick={() => void add()}>{action()}</Button>
      <Dismiss label={label()} onClick={() => { const now = item(); needs.dismissLater(props.card, `Dismissed ${quoteTitle(label())}`, () => props.dismiss(now), undefined, kinds([now])); }} />
      <Show when={!needs.compact() && waiting().length > 1}>
        <MoreMenu label={props.all!.title} actions={[{ label: `Add all ${waiting().length}`, run: () => void addAll() }, { label: `Dismiss all ${waiting().length}`, run: dismissAll }]} />
      </Show>
    </section>
  );
}

// The left-off items with a request running, which goes on when the tab is left.
const [busy, setBusy] = createSignal<ReadonlySet<string>>(new Set());

// What AI runs read and chose not to propose. One added here stays in its
// place, with Undo, until the tab is left.
function LeftOff(props: { store: Store }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  // `action` is null while the task is being made. `height`: the row's before
  // Add, which it keeps so that the next Add stays where it is, until the
  // pane's width changes.
  const [added, setAdded] = createSignal<ReadonlyMap<string, { item: LeftOffItem; action: AiAction | null; height: number }>>(new Map());
  const listed = createMemo(() => (store(), leftOffItems(props.store)));
  // One that is listed again was undone on another device.
  createEffect(() => {
    const ids = new Set(listed().map((i) => i.id));
    const kept = [...added()].filter(([id, a]) => !a.action || !ids.has(id));
    if (kept.length < added().size) setAdded(new Map(kept));
  });
  const rows = createMemo(() => {
    store();
    const kept = [...added().values()].map((a) => a.item);
    const all = new Map([...kept, ...listed()].map((i) => [i.id, i]));
    return [...all.values()].sort((a, b) => b.at.localeCompare(a.at) || b.id.localeCompare(a.id));
  });
  let section: HTMLElement | undefined;
  const watchWidth = (el: HTMLElement) => {
    section = el;
    if (typeof ResizeObserver !== "function") return;
    let last = 0;
    let frame = 0;
    const observer = new ResizeObserver(([entry]) => {
      const { width } = entry!.contentRect;
      // 0 while hidden.
      if (!width || width === last) return;
      // In the next frame: a new height in this one would resize `el` again,
      // which the browser reports as an error.
      if (last) {
        cancelAnimationFrame(frame);
        frame = requestAnimationFrame(() => setAdded(new Map([...added()].map(([id, a]) => [id, { ...a, height: 0 }]))));
      }
      last = width;
    });
    observer.observe(el);
    onCleanup(() => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    });
  };
  let head!: HTMLButtonElement;
  const [blurred, setBlurred] = createSignal(0);
  // A press takes the focus at its start, and its click is lost if the page
  // moves before it ends.
  const [pressing, setPressing] = createSignal(false);
  const down = () => setPressing(true);
  const up = () => nextTask(() => setPressing(false));
  document.addEventListener("mousedown", down, true);
  document.addEventListener("mouseup", up, true);
  onCleanup(() => {
    document.removeEventListener("mousedown", down, true);
    document.removeEventListener("mouseup", up, true);
  });
  // With nothing left in it the row stays while it has the focus, which would
  // else go to where A acts on the first card. A memo, so that it is read
  // before the last item's button leaves the page.
  const holds = createMemo<boolean>((held) => (blurred(), !rows().length && ((pressing() && held) || !!section?.contains(document.activeElement))), false);
  createEffect(() => { if (holds()) head.focus({ preventScroll: true }); });
  const row = (id: string) => {
    const find = () => rows().find((i) => i.id === id);
    const item = createMemo((last: LeftOffItem) => find() ?? last, untrack(find)!);
    const action = () => added().get(id)?.action;
    const put = (action?: AiAction | null, height = added().get(id)?.height ?? 0) => {
      const next = new Map(added());
      if (action === undefined) next.delete(id);
      else next.set(id, { item: item(), action, height });
      setAdded(next);
    };
    const running = () => busy().has(id) || undefined;
    let pressed = false;
    const run = async (work: () => Promise<void>) => {
      if (running()) return;
      pressed = true;
      setBusy(new Set([...busy(), id]));
      try { await attempt(work); } finally { setBusy(new Set([...busy()].filter((b) => b !== id))); }
    };
    let card!: HTMLDivElement;
    const add = () => run(async () => {
      put(null, card.getBoundingClientRect().height);
      try { put(await addLeftOff(props.store, item())); } catch (e) { put(); throw e; }
    });
    const undo = (made: AiAction) => run(async () => {
      const { title } = item().data!;
      await undoLeftOff(props.store, item(), made);
      put();
      // Another device added it again, say, so the list leaves it out.
      if (openTwin(props.store, title)) throw new Error(TITLE_OPEN);
    });
    // Add and Undo take each other's place, and the focus with it.
    const ref = (el: HTMLElement) => { if (pressed) take(el); };
    const title = () => item().data!.title;
    const text = createUniqueId();
    const key = `left-off:${id}`;
    return (
      <Show when={action()} fallback={
        <div ref={card} class="needs-card needs-small" data-focus-key={key}>
          <span class="needs-text" data-untrusted={item().outside ? "true" : undefined}>
            {title()}
            <span class="needs-detail">{leftOffReason(props.store, item())}</span>
          </span>
          <Button ref={ref} variant="outline" size="sm" aria-label={`Add ${title()}`} aria-disabled={running()} onClick={add}>Add</Button>
        </div>
      }>{(made) => (
        <p class="needs-done" data-focus-key={key} aria-live="polite" style={{ "min-height": `max(44px, ${added().get(id)?.height ?? 0}px)` }}>
          <span id={text}>{`Added “${title()}”`}</span>
          <Button ref={ref} variant="link" size="sm" tone="quiet" aria-describedby={text} aria-disabled={running()} onClick={() => undo(made())}>Undo</Button>
        </p>
      )}</Show>
    );
  };
  // The server adds nothing while AI is off.
  const count = () => rows().filter((i) => !added().get(i.id)?.action).length;
  const shows = () => (store(), props.store.aiEnabled && (rows().length > 0 || holds()));
  return (
    <Show when={shows()}>
      <section class="needs-group" aria-label="Left off" data-left-off ref={watchWidth}>
        <div class="needs-agent-head" data-focus-key="left-off">
          <button ref={head} type="button" class="needs-agent" data-group aria-expanded={open()} onClick={() => setOpen(!open())} onBlur={() => nextTask(() => setBlurred(blurred() + 1))}>
            <ChevronRight class="needs-chevron" size={12} aria-hidden="true" />
            <span class="needs-agent-name">{count() ? `${count()} left off` : "Left off"}</span>
          </button>
        </div>
        <Show when={open()}><For each={rows().map((i) => i.id)}>{row}</For></Show>
      </section>
    </Show>
  );
}

const ALREADY = { Task: "Already in your tasks", CalendarEvent: "Already in your calendar", Page: "Already in your notes" };
const DELETED = { Task: "Same as a deleted task", CalendarEvent: "Same as a deleted event", Page: "Same as a deleted note" };

function leftOffReason(store: Store, { reason, data, record, deleted_record: deleted }: LeftOffItem): string {
  if (reason === "unsure") return "Might not be for you";
  if (reason === "other_person") return `${data?.name || "Someone else"} was asked`;
  if (reason === "done") return "Already done";
  const title = record && titleOf(store, record);
  if (title) return `Same as “${title}”`;
  if (deleted) return DELETED[deleted];
  return record ? ALREADY[record.type] : "Already exists";
}

// Empty when this device doesn't hold the record or can't open it.
function titleOf(store: Store, { type, id }: NonNullable<LeftOffItem["record"]>) {
  if (type === "Task") return store.tasks.get(id)?.title;
  if (type === "CalendarEvent") return store.cachedEvents().find((e) => e.id === id)?.title;
  const page = pageOf(store, id);
  return page?.title && !page.locked ? noteTitle(page) : null;
}

// Where an entry held unfiled would go.
function filingPlace(store: Store, item: FileFound) {
  const { kind, destination_id: id } = item.block;
  if (kind === "recipe") return "Recipes";
  if (kind === "project") return (id && store.projects.get(id)?.name) || "a project";
  const page = pageOf(store, id ?? null);
  return page ? noteTitle(page) : "the top level";
}
