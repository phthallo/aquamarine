// Today's Needs you, a tab, a page or two cards beside the timeline: what waits for the person. Changes the AI or a
// workflow proposed (one set per run) under the agent that made them, one
// group each, folded to a line until opened; questions it asked,
// extensions' questions, people an answer named, tasks the journal sweep
// found and entries waiting to be filed; then what only needs knowing:
// agents held back, paused or stopped at the AI limit; last, what AI runs
// left off, folded and in no count. A D E act on the
// card in focus, Next and Previous move between cards, and the arrow keys move between agent groups.
import { batch, createContext, createEffect, createMemo, createResource, createSignal, createUniqueId, For, lazy, on, onCleanup, onMount, Show, Suspense, untrack, useContext, type JSX } from "solid-js";
import { ChevronRight, X } from "lucide-solid";
import { useNow, useStore } from "../solid";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { AiAction, AiContext, AiRun, LeftOffItem } from "../types";
import { startAsked, type FileFound } from "../capture";
import type { ExtensionHost, TrayOffer } from "../extensions/host";
import { hostFor } from "../extensions/hosts";
import { keysFor } from "../collection_keys";
import { attempt, notice } from "../notify";
import { causeOf, fixOf } from "../run_result";
import { hideUntilSent, summaryText, type BulkVerb } from "../ai_session";
import { fmtDate, localDay, noteTitle } from "../format";
import { dayOf } from "../zone";
import { pageOf } from "../filing";
import { askDetail, askTitle, dismissAskLater } from "../ask_later";
import { isTyping, overlayOpen } from "../keys";
import { nextTask } from "../next_task";
import { openTwin } from "../task_twin";
import { listShortcut } from "../shortcuts";
import { askText, resultCards, stateLine } from "../browser_task";
import { addLeftOff, agentGroups, asksToAnswer, burstTitle, browserNeeds, cappedWorkflows, cardKey, changeLine, decides, dismissQuestion, dropPaused, dropRemoteQuestion, dropToStart, heldSets, inOrder, isTalk, laterDismissed, laterKey, leftOffItems, openQuestions, ownerOf, pausedWorkflows, proposalSets, putBack, putOff, putOffCount, questionToShow, refreshNeeds, PEOPLE, remoteQuestions, replyOwner, setQuestionToShow, setTitle, setTrayAnswering, takeBack, TITLE_OPEN, todayOf, tuning, typedReplies, undoLeftOff, unlessGone, waitingCards, workflowsToStart, type AgentGroup, type AgentRef, type AskedAbout, type BrowserNeed, type PausedWorkflow, type Saved, type ToStart, type Unsaved } from "../needs";
import { replyInTray } from "../unsent_replies";
import { tip } from "~/ui/tip";
import { failingWatches, refreshWatches } from "../web_watches";
import { FailingWatches } from "./failing_watch";
import { followUps, refreshFollowUps, refreshStuck, stuckTasks } from "../task_agents";
import { acceptedText, canPutOff, createRun, quoteTitle, RunBar, RunCard, titleIn, titleText } from "./needs_run";
import { FollowUpCard, StuckCard } from "./stuck_tasks";
import { Button } from "~/ui/button";
import { TextField, TextFieldInput } from "~/ui/text-field";
import { ChangeSet, createTicks, type Ticks } from "~/ui/change-set";
import { EmptyState } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { InstructionsDiff } from "~/ui/instructions-diff";
import { timePassed } from "../event_times";
import { heldReason, TimePassed } from "~/ui/proposal-row";
import { CARD, createPlace, flash, holderOf, isDrawn, placesMoved, questionKey, TALK, talkCards } from "../one_place";
import { Leads } from "../one_place_links";
import { ActionArgs, hasDetails, oldInstruction } from "./ai_args";
import { MoreMenu } from "./settings/row";

import "../styles/needs_you.css";

// A group of small suggestions shows this many until asked for the rest.
const SHOWN = 3;

// Beside the timeline: the gap between cards and the padding of their box
// (needs_you.css, today.css), the note's heading with its gap, and the height
// from which a card that scrolls is still easy to read.
const GAP = 8, PAD = 4, NOTE_HEAD = 28, LEAST = 240;

// Which agent groups this device keeps open or folded, by agent id.
const OPEN_KEY = "aquamarine.needs-open";
function loadOpen(): Record<string, boolean> {
  try { return JSON.parse(localStorage.getItem(OPEN_KEY) || "{}"); } catch { return {}; }
}
function saveOpen(id: string, open: boolean) {
  try { localStorage.setItem(OPEN_KEY, JSON.stringify({ ...loadOpen(), [id]: open })); } catch { /* storage unavailable */ }
}

// A dismissed item's line, in its group until the tab is left. `undo` puts
// it back; `send`, when set, is the dismiss itself, sent as the line goes.
// `inline`: shown in the item's own place, not at its group's end.
// `link`: a place named after the text, such as Settings, Agents. A sent
// message's line has no Undo; `out` links to it on its service.
interface Dismissed { key: string; agent: AgentRef | null; text: string; link?: { label: string; go: () => void }; out?: { label: string; url: string }; undo?: () => Promise<unknown>; send?: () => Promise<unknown>; inline?: boolean }

// What the cards share: the card whose accept is the page's one filled
// button, the dismiss that leaves a line with Undo, and in a run the line
// that says what was last decided. `decided` is asked for when the card is
// pressed, and called once it is done, when another card may show.
type Decided = (text: string, undo?: () => Promise<unknown>) => void;
interface Needs {
  compact: () => boolean;
  // Whether the card is one that shows: every card but in compact.
  shows: (key: string) => boolean;
  hidden: () => boolean;
  primary: () => HTMLElement | null;
  // The run's card.
  card: () => string | null;
  decided: (placed?: boolean) => Decided;
  accept: (key: string, actions: AiAction[]) => Promise<void>;
  dismissSet: (actions: AiAction[], agent: AgentRef | null, title: string) => Promise<void>;
  dismissLater: (key: string, text: string, send: () => Promise<unknown>) => void;
  lines: () => Dismissed[];
  addLine: (line: Dismissed, of: string | null) => void;
  // `keyboard`: the focus follows to the card that comes back.
  undo: (line: Dismissed, keyboard?: boolean) => Promise<void>;
  // A row's own Undo took back what the last decision's line tells of.
  unplace: () => void;
  // A set's ticks, kept while its card is off the page.
  ticks: (key: string) => Ticks;
}
const NeedsContext = createContext<Needs>();
const useNeeds = () => useContext(NeedsContext)!;

const ReplyCard = lazy(() => import("./reply_card"));
const BrowserResults = lazy(() => import("./browser_task").then((m) => ({ default: m.Results })));
const idOf = (g: AgentGroup) => g.agent?.id ?? "";
// A browser task's results, which are added or discarded as under its answer.
const isResults = (actions: AiAction[]) => actions.length === 1 && actions[0]!.tool === "notes_add_results";

// A card's element, marked with its key, and whether its accept is the filled one.
function usePrimary(key: string) {
  const needs = useNeeds();
  const [el, setEl] = createSignal<HTMLElement>();
  return [(card: HTMLElement) => { card.dataset.card = key; setEl(card); }, () => !!el() && needs.primary() === el()] as const;
}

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

// Built anew for each workspace: the tab can stay open through a switch, and
// nothing of the last one may show, also once an answer it waited for comes.
export default function NeedsYou(props: NeedsProps) {
  const store = useStore(props.store);
  return <Show when={`${store().generation}`} keyed><Waiting {...props} /></Show>;
}

interface NeedsProps {
  store: Store;
  nav: Nav;
  // Shows this many cards and no more, beside the timeline. The list stays
  // drawn as it turns to this and back, so a card keeps what is typed in it.
  compact?: number | undefined;
  // Drawn, but out of sight.
  hidden?: boolean;
  // Escape, on a page of its own.
  back?: (() => void) | undefined;
  // Told whether an Undo line shows beside the timeline.
  undoing?: (on: boolean) => void;
}

function Waiting(props: NeedsProps) {
  const store = useStore(props.store);
  const { generation } = props.store;
  // The run's last decision, on the card `of`. `placed`: the list shows it at
  // the item's own place too.
  const [last, setLast] = createSignal<{ of: string; line: Dismissed; skip?: true; placed?: boolean } | null>(null);
  const host = () => (store(), hostFor(props.store));
  const today = () => (store(), todayOf(props.store));
  const inTalk = createMemo(() => new Set(talkCards()(store())));
  const sets = createMemo(() => (store(), laterDismissed(), proposalSets(props.store).filter((set) => !inTalk().has(cardKey.changes(set)))));
  const held = createMemo(() => (store(), heldSets(props.store)));
  const stuck = () => (store(), stuckTasks(props.store));
  const drafts = () => (store(), followUps(props.store));
  const paused = () => (store(), pausedWorkflows(props.store));
  const capped = () => (store(), cappedWorkflows(props.store));
  const [allLines, setLines] = createSignal<Dismissed[]>([]);
  const lines = createMemo(() => allLines().filter((l) => l !== last()?.line));
  const groups = createMemo(() => agentGroups({
    sets: sets(), held: held(), stuck: stuck(), followUps: drafts(), paused: paused(), capped: capped(),
    kept: lines().map((l) => l.agent)
  }));
  const lined = (g: AgentGroup) => lines().some((l) => !l.inline && (l.agent?.id ?? null) === (g.agent?.id ?? null));
  const waiting = createMemo(() => groups().filter((g) => decides(g) || lined(g)));
  // The agents' and workflows' groups in the order they first showed. One
  // that went keeps its place, as Undo can bring it back, until none is left.
  const order = createMemo((was: string[]) => {
    const now = waiting().flatMap((g) => g.agent?.id ?? []);
    const kept = now.some((id) => was.includes(id)) ? was : [];
    return [...kept, ...now.filter((id) => !kept.includes(id))];
  }, []);
  const deciding = createMemo(() => inOrder(waiting(), order()));
  const cardKeys = createMemo(() => (store(), waitingCards(props.store, order()).filter((key) => !inTalk().has(key))));
  const run = createRun(cardKeys);
  const compact = () => !!props.compact;
  const top = createMemo((was: string[]) => (props.compact ? firstCards(cardKeys(), was, props.compact, (key) => holds(key)) : []), [], { equals: (a, b) => a.join("\n") === b.join("\n") });
  const shows = (key: string) => !compact() || top().includes(key);
  createEffect(on(top, () => run.settle(), { defer: true }));
  const ticks = new Map<string, Ticks>();
  // Beside the timeline, a decision has its line as in a run.
  const decidedOn = () => run.card() ?? (compact() ? "compact" : null);
  const statusOnly = createMemo(() => groups().filter((g) => g.agent && !decides(g) && !lined(g)));
  const asked = () => (store(), openQuestions(props.store).filter((run) => !inTalk().has(laterKey.question(run.id))));
  const remote = () => (store(), remoteQuestions(props.store));
  const browsing = () => (store(), browserNeeds(props.store));
  // Those started here stay, as a line that says so, until the tab is left.
  const [started, setStarted] = createSignal<ToStart[]>([]);
  const toStart = () => (store(), [...workflowsToStart(props.store).filter((w) => !started().some((s) => s.id === w.id)), ...started()]
    .sort((a, b) => b.at.localeCompare(a.at)));
  const offers = () => host()?.trayRows(today()) ?? [];
  const people = () => host()?.peopleProposals(today()) ?? [];
  // Mounted from the first proposal on, so the Added line and its Undo
  // outlive the proposal.
  const proposing = createMemo((was: boolean) => was || people().length > 0, false);
  const chat = () => (store(), props.store.captureChat);
  // Added and filed ones stay, as a done line with Undo.
  const found = () => chat().found;
  const toFile = () => chat().toFile;
  const PeopleProposals = lazy(() => (hostFor(props.store) as ExtensionHost).peopleProposalView());
  const asks = () => (store(), asksToAnswer(props.store));
  const noteTitleOf = (id: string) => {
    const page = pageOf(props.store, id);
    return page ? noteTitle(page) : "a note";
  };
  const watches = () => (store(), failingWatches(props.store));
  const status = () => statusOnly().length || watches().length;
  const decisions = () => deciding().length || asked().length || remote().length || browsing().length || offers().length || proposing() || found().length || toFile().length || asks().length || toStart().length;

  // A run decided the last card, so the lines of others don't keep the list.
  const cleared = createMemo((was: boolean) => !cardKeys().length && (was || untrack(run.going)), false);
  const nothing = () => !decisions() || cleared();

  // The first agent or workflow to show starts open, unless this device
  // folded it; a group stays as this device left it.
  const [open, setOpen] = createSignal(loadOpen());
  const isOpen = (g: AgentGroup) => !g.agent || (open()[g.agent.id] ?? g.agent.id === order()[0]);
  // The first card of the group that A or D opened, until it shows: the code
  // of a message's card can still be loading.
  let opened: string | null = null;
  const toggle = (g: AgentGroup) => {
    if (!g.agent) return;
    const next = !isOpen(g);
    opened = null;
    setOpen({ ...open(), [g.agent.id]: next });
    saveOpen(g.agent.id, next);
  };
  const openNext = () => {
    const groups = deciding().filter(decides);
    if (run.card() || run.settling() || !groups.length || groups.some(isOpen)) return;
    toggle(groups[0]);
    opened = cardKeys()[0];
    focusOpened();
  };
  const focusOpened = () => {
    const card = cards().find((c) => c.dataset.card === opened);
    if (!card) return;
    opened = null;
    const at = document.activeElement;
    if (!listed() || run.card() || current() || isTyping(at) || !onPage(at)) return;
    run.settle();
    card.focus();
  };

  // Dismiss leaves a line with Undo. Where the server strips a dismissed
  // change, the dismiss is sent when the line goes; elsewhere it is sent
  // now and Undo puts the changes back.
  const bulk = async (key: string, actions: AiAction[], verb: BulkVerb) => {
    // The first press tells how it went.
    if (props.store.ai.bulks.get(key)?.running) return false;
    await props.store.ai.bulk(key, actions, verb);
    if (props.store.stale(generation)) return false;
    const failed = props.store.ai.bulks.get(key)?.failed ?? [];
    if (failed.length) notice({ kind: "failed", text: failed[0].error });
    return failed.length === 0;
  };
  const addLine = (line: Dismissed, of = decidedOn()) => batch(() => {
    setLines([...allLines().filter((l) => l.key !== line.key), line]);
    // The run can dismiss a card of a folded group, whose heading would hide
    // the Undo. One that the member folded stays so.
    if (line.agent) setOpen({ [line.agent.id]: true, ...open() });
    if (of && of === run.card()) run.settle();
    setLast(of ? { of, line } : null);
  });
  const decided = (placed = false): Decided => {
    const of = decidedOn();
    return (text, undo) => {
      if (!of) return;
      if (of === run.card()) run.settle();
      setLast({ of, placed, line: { key: of, agent: null, text, ...(undo && { undo }) } });
    };
  };
  const accept = async (key: string, actions: AiAction[]) => {
    const say = decided();
    await bulk(key, actions, "apply");
    // Also when others of the set were refused.
    const made = actions.map((a) => props.store.ai.latest(a)).filter((a) => a.status === "applied");
    if (!made.length || props.store.stale(generation)) return;
    const undoable = made.filter((a) => a.undoable);
    say(acceptedText(setTitle(props.store, made)), undoable.length ? () => bulk(`${key}:undo`, undoable, "undo") : undefined);
  };
  // A dismiss that waits, sent when its line goes. A switch of workspace
  // clears the notices shown before it ends.
  const sendHidden = (keys: string[], send: () => Promise<unknown>) => async () => {
    try { await send(); } catch (e) { await props.store.leaving; throw e; } finally { hideUntilSent(keys, false); }
  };
  const dismissSet = async (actions: AiAction[], agent: AgentRef | null, title: string) => {
    // By the changes, not the run: People pages' rows of one run are
    // dismissed one by one, each with its own line.
    const of = decidedOn();
    const ids = actions.map((a) => a.id);
    const key = `needs:${ids.join(",")}`;
    // A dismissed offer of Auto says where the member can still turn it on.
    if (actions[0]?.tool === "workflows_set_level") {
      const path = `workflows?workflow=${String(actions[0].arguments.workflow)}`;
      if (await bulk(key, actions, "reject")) {
        addLine({ key, agent, text: "You can turn on Auto in", link: { label: "Workflows", go: () => props.nav.go(path) }, undo: () => bulk(`${key}:back`, actions, "reopen") }, of);
      }
      return;
    }
    const text = oldInstruction(actions[0]) ? `Kept ${oldInstruction(actions[0])}` : `${isResults(actions) ? "Discarded" : "Dismissed"} ${quoteTitle(title)}`;
    // The server can't put back what a dismiss strips: changes of runs
    // that read encrypted records (`read_updated_at` marks a device's) or
    // that write an encrypted note.
    const strips = keysFor(props.store).encryptedCollections().length > 0
      || actions.some((a) => a.read_updated_at)
      || (await Promise.all(actions.map((a) => props.store.sealsNoteOf(a)))).some(Boolean);
    if (props.store.stale(generation)) return;
    if (strips) {
      hideUntilSent(ids, true);
      addLine({ key, agent, text, undo: async () => hideUntilSent(ids, false), send: sendHidden(ids, async () => {
        const failed = (await props.store.ai.bulk(key, actions, "reject")).find((f) => !f.refused);
        if (failed) throw new Error(failed.error);
      }) }, of);
      return;
    }
    if (await bulk(key, actions, "reject")) addLine({ key, agent, text, undo: () => bulk(`${key}:back`, actions, "reopen") }, of);
  };
  const dismissLater = (key: string, text: string, send: () => Promise<unknown>) => {
    // The line first: its Undo then takes the focus before the app's focus
    // watcher sees that the card is gone and moves it to the page's heading.
    // An item whose dismiss fails shows again beside the notice.
    addLine({ key, agent: null, text, inline: true, undo: async () => hideUntilSent([key], false), send: sendHidden([key], send) });
    hideUntilSent([key], true);
  };
  const undo = async (line: Dismissed, keyboard = false) => {
    const from = last();
    const waited = cardKeys();
    setLines(allLines().filter((l) => l !== line));
    if (from?.line === line) {
      setLast(null);
      focusRun();
    }
    const at = document.activeElement;
    let undone: unknown = true;
    undoing++;
    if (line.undo) await attempt(async () => { undone = await line.undo!(); });
    undoing--;
    if (undone === false && from?.line === line && !last()) setLast(from);
    const now = document.activeElement;
    // Not once the member has moved the focus. It is on the page or its
    // heading after the Undo button has gone.
    if (!keyboard || run.card() || (now && now !== at && now !== document.body && !now.matches("h1"))) return;
    const back = cardKeys().find((key) => !waited.includes(key));
    const card = back && [...list.querySelectorAll<HTMLElement>("[data-need]")].find((c) => c.dataset.card === back);
    if (!card) return;
    // fit can have hidden it already, and shows a card in use.
    card.removeAttribute("inert");
    card.focus();
    fit();
  };
  const sendAll = () => {
    const waiting = allLines().filter((l) => l.send);
    setLines([]);
    for (const line of waiting) void attempt(line.send!);
  };
  // While the store still sends to the workspace being left.
  const sendBeforeLeaving = () => { if (props.store.leaving) sendAll(); };

  const askedOn = (w: ToStart) => {
    const day = dayOf(new Date(w.at), props.store.timezone);
    return `Asked ${day === today() ? "today" : fmtDate(localDay(day))}`;
  };
  const runAsked = async (w: ToStart) => {
    try {
      if (!(await startAsked(props.store, w.workflow_id, w.id))) return;
      setStarted([...started(), w]);
      props.store.captureChat.workflowAnswered(w.id, true);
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

  let list!: HTMLDivElement;
  const cards = () => [...list.querySelectorAll<HTMLElement>("[data-need]:not([inert])")];
  // A card in use: it has the focus, its draft is open or its request runs.
  // The focus doesn't keep it from making way for one that Undo brings back.
  let undoing = 0;
  const inUse = (card: HTMLElement) => (!undoing && card.contains(document.activeElement)) || !!card.querySelector(".reply-field, .reply-sending") || card.getAttribute("aria-busy") === "true";
  const holds = (key: string) => cards().some((c) => c.dataset.card === key && inUse(c));
  const current = () => cards().find((c) => c.contains(document.activeElement)) ?? null;
  // The card in focus, else the first: its accept is the filled button.
  const [primary, setPrimary] = createSignal<HTMLElement | null>(null);
  const pick = () => setPrimary(current() ?? cards()[0] ?? null);
  // Focus goes to the title of the run's card, or as the list comes back to
  // what starts the next run. Not from a field elsewhere on the page.
  let runBox: HTMLElement | undefined;
  const focusRun = () => {
    if (props.hidden) return;
    const at = document.activeElement;
    if (at && !list.contains(at) && isTyping(at)) return;
    const card = run.card() ? runBox : null;
    const to = card ? titleIn(card) ?? card : compact() ? cards()[0] : list.querySelector<HTMLElement>("[data-start-run]") ?? cards()[0] ?? list.querySelector<HTMLElement>(".empty-state-title");
    if (!to) return;
    if (!to.hasAttribute("tabindex") && !to.matches("button")) to.tabIndex = -1;
    list.firstElementChild?.scrollIntoView?.({ block: "nearest" });
    to.focus({ preventScroll: true });
  };
  createEffect(on(run.card, (now, was) => {
    if (!now && !was) return;
    // One that came back, as its decision was refused, has no line.
    if ((was && run.handled(was) && last()?.of !== was) || (now && last()?.of === now)) setLast(null);
    if (!now && last()?.skip) setLast(null);
    focusRun();
  }, { defer: true }));
  // The run's card can hold several talks, which go one by one, or talks with
  // other changes, whose title doesn't read well in a line.
  const named = () => {
    const set = sets().find((set) => cardKey.changes(set) === run.card()) ?? [];
    if (set.length > 1 && set.some(isTalk)) return `${set.length} ${set.every(isTalk) ? "talks" : "changes"}`;
    return quoteTitle(titleText(runBox!));
  };
  const skip = () => {
    const of = run.card();
    if (!of || !runBox || run.settling()) return;
    setLast({ of, skip: true, line: { key: of, agent: null, text: `Skipped ${named()}`, undo: async () => run.skip(of, false) } });
    run.skip(of, true);
  };
  const tomorrow = () => {
    const of = run.card();
    if (!of || !runBox || run.settling() || !canPutOff(props.store, of)) return;
    run.press();
    setLast({ of, line: { key: of, agent: null, text: `Back tomorrow: ${named()}`, undo: async () => takeBack(props.store, of) } });
    putOff(props.store, of);
  };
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
  // always. The day's note gives way to that one: to its heading and box
  // (`data-note="head"`), then to its box. Reads only sizes that the outcome
  // leaves as they are, so that it can't go back and forth.
  const sizes = typeof ResizeObserver === "function" ? new ResizeObserver(() => fit()) : null;
  const watched = new WeakSet<Element>();
  const watchSize = (el: Element) => { if (!watched.has(el)) { watched.add(el); sizes?.observe(el); } };
  const fit = () => {
    place();
    placesMoved();
  };
  const place = () => {
    const columns = list.closest<HTMLElement>(".today-timeline");
    const all = [...list.querySelectorAll<HTMLElement>("[data-need]")];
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
    const note = Math.max(height * 0.3, 180);
    let used = 0, shown = 0, full = false;
    const later = all.findIndex((c, i) => i > 0 && inUse(c));
    all.forEach((c, i) => {
      const at = used ? used + GAP : 0;
      // The one in use shrinks under those before it, while that leaves it room.
      const first = later > 0 && i < later ? at + whole(c) + GAP + LEAST <= room - note : !i;
      const show = first || i === later || (!full && shown < props.compact! && at + whole(c) <= room - note);
      c.toggleAttribute("inert", !show);
      if (!show) return void (full = true);
      used = at + whole(c);
      shown++;
    });
    const last = all.filter((c) => !c.hasAttribute("inert")).at(-1);
    for (const c of all) c.toggleAttribute("data-last", c === last);
    const status = list.querySelector(":scope > .needs-status");
    const wanted = Math.min(used || (status?.scrollHeight ?? 0), LEAST);
    if (wanted <= room - note) columns!.removeAttribute("data-note");
    else columns!.dataset.note = wanted <= room - (composer?.offsetHeight ?? 0) - NOTE_HEAD ? "head" : "box";
  };
  const onPage = (at: EventTarget | null) => at === document.body || (at instanceof Node && (list.closest(".page") ?? list).contains(at));
  const press = (selector: string, decide = true) => {
    // What was left off is no card, so its keys must not decide the first one.
    if (document.activeElement?.closest("[data-left-off]")) return;
    if (!current() && opened && cardKeys().includes(opened)) return;
    const card = current() ?? (compact() ? null : cards()[0]);
    if (!card && decide) return openNext();
    card?.querySelector<HTMLButtonElement>(selector)?.click();
  };
  // Keys work from anywhere on Today's page, such as the tab just clicked,
  // but not from another pane or a dialog.
  const onKey = (e: KeyboardEvent) => {
    if (props.hidden || e.defaultPrevented || isTyping(e.target)) return;
    // The focus can move to another button while Enter is down, and each
    // repeat would click it.
    if (e.repeat && e.key === "Enter" && e.target instanceof Node && list.contains(e.target)) return e.preventDefault();
    const asked = listShortcut(e);
    if (!asked && (e.ctrlKey || e.metaKey || e.altKey)) return;
    if (!onPage(e.target)) return;
    // The timeline beside the cards has the page's other keys.
    if (compact() && (asked || !current())) return;
    // Up and down move between the agents' headings while one has focus.
    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && e.target instanceof HTMLElement && e.target.matches("[data-group]")) {
      const heads = [...list.querySelectorAll<HTMLElement>("[data-group]")];
      const i = heads.indexOf(e.target);
      heads[Math.max(0, Math.min(heads.length - 1, e.key === "ArrowDown" ? i + 1 : i - 1))]?.focus();
      e.preventDefault();
      return;
    }
    const key = e.key.toLowerCase();
    // A key held down would decide the next cards too.
    if (e.repeat && !asked) return;
    if (run.card() && !asked) {
      const own = { s: skip, t: tomorrow, escape: run.stop }[key];
      if (own) {
        if (e.shiftKey || overlayOpen()) return;
        own();
        e.preventDefault();
        return;
      }
    }
    if (key === "escape" && props.back) {
      if (e.shiftKey || overlayOpen()) return;
      props.back();
      e.preventDefault();
      return;
    }
    if (asked === "next" || asked === "previous") {
      const all = cards();
      const at = current();
      const i = at ? all.indexOf(at) : -1;
      all[Math.max(0, Math.min(all.length - 1, asked === "next" ? i + 1 : i < 0 ? 0 : i - 1))]?.focus();
    } else if (asked) return;
    else if (key === "a") press("[data-key=a], .uc-decide .accept");
    else if (key === "d") press("[data-key=d], .uc-decide button:last-child");
    else if (key === "e") press("[data-key=e]", false);
    else return;
    e.preventDefault();
  };

  const listed = createMemo(() => !compact() && !props.hidden);
  createEffect(on(listed, (now) => {
    if (!now) return run.stop();
    void refreshNeeds(props.store);
    void refreshWatches(props.store);
    void refreshStuck(props.store);
    void refreshFollowUps(props.store);
  }));
  onMount(() => {
    document.addEventListener("keydown", onKey);
    const later = () => queueMicrotask(() => {
      follow();
      pick();
      // The card has loaded.
      if (runBox && document.activeElement === runBox && titleIn(runBox)) focusRun();
    });
    // Also once the run is over, as its last card gives way to the list.
    list.addEventListener("click", (e) => {
      // Undo takes the focus as it shows, so a second Enter (`detail` 0) or
      // the end of a double click (2) can reach it.
      const target = e.target as Element;
      if (!run.settling() || (e.detail === 1 && target.closest(".needs-done"))) {
        // The button can go before its card does, and take the focus with it.
        if (compact() && target.closest("button:not([aria-expanded], [aria-haspopup], [data-key=e])")) current()?.focus({ preventScroll: true });
        return;
      }
      e.preventDefault();
      e.stopPropagation();
    }, true);
    list.addEventListener("focusin", () => {
      const card = current();
      if (card) focused = { card, at: cards().indexOf(card) };
      pick();
    });
    list.addEventListener("focusout", later);
    const watch = new MutationObserver(() => { fit(); focusOpened(); later(); });
    // The attributes: an open message, and the rows of a draft being edited.
    watch.observe(list, { childList: true, subtree: true, attributes: true, attributeFilter: ["data-open", "rows"] });
    pick();
    // A dismiss still waiting is sent as the tab or the window goes.
    window.addEventListener("pagehide", sendAll);
    props.store.addEventListener("save-drafts", sendBeforeLeaving);
    onCleanup(() => {
      document.removeEventListener("keydown", onKey);
      window.removeEventListener("pagehide", sendAll);
      props.store.removeEventListener("save-drafts", sendBeforeLeaving);
      watch.disconnect();
      sizes?.disconnect();
      list.closest(".today-timeline")?.removeAttribute("data-note");
      if (!props.store.stale(generation)) sendAll();
    });
  });

  // The question opened from a widget: in view and focused in the open
  // conversation that has it, or once its card shows, or the Undo of the line
  // that took its place. One that this device doesn't hold yet is asked for
  // first.
  const showQuestion = (id: string) => {
    const talk = holderOf(questionKey(id));
    if (talk?.rank === TALK && isDrawn(talk.el)) {
      setQuestionToShow(null);
      talk.el.scrollIntoView?.({ block: "nearest" });
      flash(talk.el);
      (talk.el.querySelector<HTMLElement>("button") ?? talk.el.closest("[data-ai-ui], .today-tray")?.querySelector("textarea"))?.focus({ preventScroll: true });
      return true;
    }
    const at = [...list.querySelectorAll<HTMLElement>("[data-question], [data-line]")]
      .find((el) => el.dataset.question === id || el.dataset.line === laterKey.question(id));
    const target = at?.dataset.line ? at.querySelector("button") : at;
    if (!target?.isConnected || props.hidden) return false;
    setQuestionToShow(null);
    target.focus({ preventScroll: true });
    target.scrollIntoView?.({ block: "center" });
    return true;
  };
  createEffect(on(questionToShow, async (id) => {
    if (id && run.card()) run.stop();
    if (!id || showQuestion(id)) return;
    // This first runs before the screen is put in the page (lazyScreen),
    // where nothing can take focus.
    await new Promise<void>(nextTask);
    if (questionToShow() !== id || showQuestion(id)) return;
    await refreshNeeds(props.store);
    if (questionToShow() === id && !showQuestion(id)) setQuestionToShow(null);
  }));

  // Beside the timeline only the last line shows, one left by the full list too.
  const shownLine = createMemo(() => last()?.line ?? (compact() ? allLines().at(-1) : undefined));
  createEffect(() => props.undoing?.(compact() && !!shownLine()));
  createEffect(on([() => props.compact, () => props.hidden], () => fit()));
  const needs: Needs = {
    compact, shows, hidden: () => !!props.hidden, primary: () => (compact() ? null : primary()), card: run.card,
    decided, accept, dismissSet, dismissLater, lines: () => (compact() ? [] : lines()), addLine, undo,
    unplace: () => { if (last()?.placed) setLast(null); },
    ticks: (key) => ticks.get(key) ?? ticks.set(key, createTicks()).get(key)!
  };
  const hidden = (key: string) => laterDismissed().has(key);
  const threadOf = (run: AiRun) => props.store.ai.threads.find((t) => t.runs.includes(run));
  const lineOf = (key: string) => needs.lines().find((l) => l.key === key);

  const askedCard = (id: string) => {
    const run = untrack(asked).find((r) => r.id === id)!;
    return <Asked store={props.store} id={id} title={run.question!.text} from="AI" options={run.question!.options}
      answer={(text) => props.store.ai.ask(text, {} as AiContext, threadOf(run)?.id)}
      open={() => {
        const thread = threadOf(run);
        // The write box is the reply field of its own conversation.
        const box = thread?.id === props.store.ai.boxId && list.closest(".today-timeline")?.querySelector<HTMLElement>(":scope > .today-tray:not([hidden]) .composer textarea");
        if (box) box.focus();
        else if (thread) props.nav.aiThread?.(thread.id);
      }} />;
  };
  const remoteCard = (id: string) => {
    const q = untrack(remote).find((r) => r.id === id)!;
    const goal = q.question.goal_id;
    return <Asked store={props.store} id={id} title={q.question.text} from={q.workflow_name ?? "AI"} options={q.question.options} types={!!goal || !!q.question.about}
      about={q.question.about} unsaved={q.question.unsaved} go={props.nav} gone={remote().find((r) => r.id === id)?.gone}
      typed={(text) => {
        if (text.trim()) typedReplies.set(id, { owner: replyOwner(props.store), question: q, text });
        else typedReplies.delete(id);
      }}
      answer={async (text) => {
        // Saved on the record or in the member's memory: it starts no run.
        if (q.question.about) return (await import("../about_you")).answerAbout(props.store, id, text);
        // Kept with the goal for the next daily check: it starts no run.
        if (goal) {
          await props.store.api.answerGoal(goal, id, text);
          dropRemoteQuestion(id);
          return true;
        }
        // Only the capture box acts on what its run answers, such as
        // a workflow to start.
        if (q.capture) {
          await props.store.captureChat.answer(text, q);
          dropRemoteQuestion(id);
          return true;
        }
        const run = await props.store.api.aiRun(text, {} as AiContext, q.conversation_id);
        dropRemoteQuestion(id);
        props.store.ai.track(run);
        return true;
      }}
      open={q.capture ? () => replyInTray(props.store, q, q.question.text) : goal || q.workflow_name ? undefined : () => void attempt(async () => {
        if (await props.store.ai.resumeChat(q.conversation_id)) props.nav.aiThread?.(props.store.ai.chatId!);
      })} />;
  };
  const browserCard = (id: string) => (
    <Show when={browsing().find((b) => b.id === id)}>{(item) => <BrowserAsk store={props.store} nav={props.nav} item={item()} />}</Show>
  );
  const peopleCard = (done = decided()) => (
    <Show when={host()}>{(h) => (
      <section class="needs-card" data-need data-card={PEOPLE} tabindex="-1" aria-label="People to add">
        <Suspense><PeopleProposals store={props.store} host={h()} proposals={people()} go={(route) => props.nav.go(route)} done={done} /></Suspense>
      </section>
    )}</Show>
  );
  // `only`: the one item to show, by its key, with no heading.
  const startGroup = (only?: string) => (
    <Group title="Workflows to run" items={toStart()} only={only} action="Run" keyOf={laterKey.start}
      label={(w) => w.workflow_name} detail={askedOn}
      done={(w) => (started().includes(w) ? `Started “${w.workflow_name}”` : null)}
      next={{ label: "Open workflow", go: (w) => props.nav.go(`workflows?workflow=${w.workflow_id}`) }}
      open={(w) => { const page = pageOf(props.store, w.page_id); return page && (() => props.nav.page(page.id)); }}
      add={runAsked} dismiss={dismissStart} />
  );
  const foundGroup = (only?: string) => (
    <Group title="Tasks from your journal" items={found()} only={only} keyOf={laterKey.found}
      label={(f) => f.title} detail={(f) => f.quote}
      done={(f) => (f.added ? `Added “${f.title}”` : null)}
      add={(f) => props.store.captureChat.addFound(f.key)} dismiss={(f) => props.store.captureChat.dismissFound(f.key)}
      undo={(f) => props.store.captureChat.dismissFound(f.key)} />
  );
  const fileGroup = (only?: string) => (
    <Group title="Entries to file" items={toFile()} only={only} keyOf={laterKey.file}
      label={(f) => `${f.block.title} in ${filingPlace(props.store, f)}`} detail={(f) => f.entry.text}
      done={(f) => (f.filed ? `Filed “${f.block.title}” in ${filingPlace(props.store, f)}` : null)}
      add={(f) => props.store.captureChat.addFiling(f.key)} dismiss={(f) => props.store.captureChat.dismissFiling(f.key)}
      undo={(f) => props.store.captureChat.dismissFiling(f.key, (id) => props.nav.page(id))} />
  );
  const askGroup = (only?: string) => (
    <Group title="Suggestions to answer" items={asks()} only={only} action="Open" keyOf={laterKey.ask}
      label={(a) => askTitle(a, noteTitleOf(a.pageId))} detail={askDetail} done={() => null}
      add={async (a) => props.nav.page(a.pageId)} dismiss={async (a) => dismissAskLater(props.store, a)} />
  );
  // The run's card, built once for each key.
  const cardOf = (key: string): JSX.Element => untrack(() => {
    const [kind, id] = [key.slice(0, key.indexOf(":")), key.slice(key.indexOf(":") + 1)];
    switch (kind) {
      case "changes": {
        const find = () => sets().find((set) => cardKey.changes(set) === key);
        const agent = ownerOf(find()![0]);
        return find()![0].reply
          ? <Reply store={props.store} nav={props.nav} id={id} agent={agent} />
          : <SetCard store={props.store} nav={props.nav} find={find} agent={agent} alone />;
      }
      case "stuck": return <Stuck store={props.store} nav={props.nav} item={stuck().find((s) => cardKey.stuck(s) === key)!} />;
      case "follow_up": return <FollowUp store={props.store} nav={props.nav} item={drafts().find((f) => cardKey.followUp(f) === key)!} />;
      case "question": return asked().some((r) => r.id === id) ? askedCard(id) : remoteCard(id);
      case "start": return startGroup(key);
      case "browser": return browserCard(id);
      case "offer": return <Offer store={props.store} offer={offers().find((o) => laterKey.offer(o) === key)!} today={today()} />;
      case "found": return foundGroup(key);
      case "file": return fileGroup(key);
      case "ask": return askGroup(key);
      default: return peopleCard();
    }
  });
  const lastLine = () => <Show when={shownLine()} keyed>{(line) => <DismissedLine line={line} />}</Show>;

  return (
    <NeedsContext.Provider value={needs}>
      <div class="needs" data-compact={compact() ? "" : undefined} ref={list}>
        <Show when={run.card() || cardKeys().length}><RunBar run={run} count={cardKeys().length} /></Show>
        <Show when={!run.card()} fallback={<>
          <RunCard run={run} card={cardOf} tomorrow={(store(), canPutOff(props.store, run.card() ?? ""))} skip={skip} putOff={tomorrow} ref={(el) => { runBox = el; }} />
          {lastLine()}
        </>}>
        <Show when={compact() || (!nothing() && !last()?.placed)}>{lastLine()}</Show>
        <Show when={!nothing()} fallback={<Show when={!compact()}><EmptyState title="Nothing needs you">{putOffCount(store()) ? `${putOffCount(store())} back tomorrow` : undefined}</EmptyState>{lastLine()}</Show>}>
          <For each={deciding().map(idOf)}>{(id) => {
            // By id, so that a sync, which makes new groups, keeps the cards
            // with what is being typed in them.
            const group = createMemo((last: AgentGroup) => deciding().find((g) => idOf(g) === id) ?? last, deciding().find((g) => idOf(g) === id)!);
            return <AgentSets store={props.store} nav={props.nav} group={group()} open={compact() || isOpen(group())} toggle={() => toggle(group())} />;
          }}</For>
          <For each={asked().map((r) => r.id).filter((id) => shows(laterKey.question(id)))}>{(id) => (
            <Show when={!hidden(laterKey.question(id))} fallback={<DismissedLine line={lineOf(laterKey.question(id))} />}>{askedCard(id)}</Show>
          )}</For>
          {/* By id, so that the refresh as the tab opens keeps the focus. */}
          <For each={remote().map((q) => q.id).filter((id) => shows(laterKey.question(id)))}>{(id) => (
            <Show when={!hidden(laterKey.question(id))} fallback={<DismissedLine line={lineOf(laterKey.question(id))} />}>{remoteCard(id)}</Show>
          )}</For>
          {startGroup()}
          <For each={browsing().filter((b) => shows(cardKey.browser(b))).map((b) => b.id)}>{browserCard}</For>
          <For each={offers().filter((o) => shows(laterKey.offer(o)))}>{(offer) => (
            <Show when={!hidden(laterKey.offer(offer))} fallback={<DismissedLine line={lineOf(laterKey.offer(offer))} />}>
              <Offer store={props.store} offer={offer} today={today()} />
            </Show>
          )}</For>
          <Show when={proposing() && shows(PEOPLE)}>{peopleCard((text, undo) => decided()(text, undo))}</Show>
          {foundGroup()}
          {fileGroup()}
          {askGroup()}
        </Show>
        {/* Beside the timeline only with no card, as what the count is of. */}
        <Show when={status() && !(compact() && cardKeys().length)}>
          <section class="needs-status" aria-label="Agents and workflows">
            <For each={statusOnly()}>{(group) => <StatusOnly store={props.store} nav={props.nav} group={group} />}</For>
            <FailingWatches store={props.store} />
          </section>
        </Show>
        <LeftOff store={props.store} />
        </Show>
      </div>
    </NeedsContext.Provider>
  );
}

// One run's set of changes, drawn once: `find` answers it as each sync makes
// it anew, so that the card keeps its ticks and its open "Why?".
function SetCard(props: { store: Store; nav: Nav; find: () => AiAction[] | undefined; agent: AgentRef | null; alone?: boolean }) {
  const set = createMemo((last: AiAction[]) => props.find() ?? last, untrack(() => props.find()!));
  return untrack(set).every(isTalk)
    ? <TalkRows store={props.store} actions={set()} agent={props.agent} card={cardKey.changes(untrack(set))} />
    : <ProposalCard store={props.store} nav={props.nav} actions={set()} agent={props.agent} alone={props.alone} />;
}

// One agent's group: its name, a quiet status line, and while open its
// cards, three sets until asked for the rest, then the Dismissed lines.
// Folded, the heading says what waits first and how many. Sets of no agent
// stand alone, as cards under no heading.
function AgentSets(props: { store: Store; nav: Nav; group: AgentGroup; open: boolean; toggle: () => void }) {
  const needs = useNeeds();
  const [all, setAll] = createSignal(false);
  const [showHeld, setShowHeld] = createSignal(false);
  // Only an agent's or workflow's group folds past three; ungrouped sets,
  // such as a booking request, all show.
  const more = () => (all() || needs.compact() || !props.group.agent ? 0 : Math.max(0, props.group.sets.length - SHOWN));
  const shown = () => (more() ? props.group.sets.slice(0, SHOWN) : props.group.sets.filter((set) => needs.shows(cardKey.changes(set))));
  const agent = () => props.group.agent;
  const about = createUniqueId();
  const card = (key: string) => <SetCard store={props.store} nav={props.nav} find={() => props.group.sets.find((set) => cardKey.changes(set) === key)} agent={agent()} alone={needs.compact()} />;
  const lines = () => needs.lines().filter((l) => !l.inline && (l.agent?.id ?? null) === (agent()?.id ?? null));
  const count = () => props.group.sets.length + props.group.stuck.length + props.group.followUps.length;
  const summary = () => {
    const g = props.group;
    const first = g.stuck[0]?.title ?? g.followUps[0]?.title ?? (g.sets[0] ? setTitle(props.store, g.sets[0]) : "");
    return first || "Untitled";
  };
  const body = () => <>
    <For each={props.group.stuck.filter((s) => needs.shows(cardKey.stuck(s)))}>{(item) => <Stuck store={props.store} nav={props.nav} item={item} />}</For>
    <For each={props.group.followUps.filter((f) => needs.shows(cardKey.followUp(f)))}>{(item) => <FollowUp store={props.store} nav={props.nav} item={item} />}</For>
    <For each={shown().flatMap((set) => (set[0]?.reply ? [set[0].id] : []))}>{(id) => <Reply store={props.store} nav={props.nav} id={id} agent={agent()} />}</For>
    <For each={shown().filter((set) => !set[0]?.reply).map(cardKey.changes)}>{card}</For>
    <Show when={more()}>
      <Button variant="link" size="sm" tone="quiet" class="needs-more" onClick={() => setAll(true)}>Show {more()} more</Button>
    </Show>
    <For each={lines()}>{(line) => <DismissedLine line={line} />}</For>
    <Show when={showHeld()}><For each={props.group.held}>{(set) => <HeldSet store={props.store} actions={set} />}</For></Show>
  </>;
  return (
    <Show when={agent()} fallback={body()}>{(named) => (
      <section class="needs-group" aria-label={named().name} data-open={props.open ? "" : undefined}>
        <div class="needs-agent-head">
          <button type="button" class="needs-agent" data-group aria-expanded={props.open} aria-label={named().name} aria-describedby={props.open ? undefined : about} onClick={props.toggle}
            ref={(el) => tip(el, () => (!props.open && count() > 1 ? `${count()} waiting` : ""), "bottom-start")}>
            <ChevronRight class="needs-chevron" size={14} aria-hidden="true" />
            <span class="needs-dot" data-workflow={named().workflow ? "" : undefined} aria-hidden="true" />
            <span class="needs-agent-name">{named().name}</span>
            <Show when={!props.open && count()}>
              <span class="needs-agent-summary" id={about}>{summary()}<Show when={count() > 1}><span class="sr-only">, {count()} waiting</span></Show></span>
            </Show>
          </button>
          <GroupStatus store={props.store} nav={props.nav} group={props.group} showHeld={showHeld()}
            toggleHeld={() => {
              if (!props.open) props.toggle();
              setShowHeld(!showHeld());
            }} />
        </div>
        <Show when={props.open}>{body()}</Show>
      </section>
    )}</Show>
  );
}

// An agent with nothing to decide: one line with its status.
function StatusOnly(props: { store: Store; nav: Nav; group: AgentGroup }) {
  const [showHeld, setShowHeld] = createSignal(false);
  return (
    <div class="needs-status-agent">
      <p class="needs-status-line">
        <span class="needs-status-name"><span class="needs-dot" data-workflow={props.group.agent!.workflow ? "" : undefined} aria-hidden="true" />{props.group.agent!.name}</span>
        <GroupStatus store={props.store} nav={props.nav} group={props.group} showHeld={showHeld()} toggleHeld={() => setShowHeld(!showHeld())} />
      </p>
      <Show when={showHeld()}><For each={props.group.held}>{(set) => <HeldSet store={props.store} actions={set} />}</For></Show>
    </div>
  );
}

// Held back, stopped at the AI limit, paused: text in the periphery, a
// quiet link each.
function GroupStatus(props: { store: Store; nav: Nav; group: AgentGroup; showHeld: boolean; toggleHeld: () => void }) {
  const name = () => props.group.agent?.name ?? "";
  return (
    <span class="needs-agent-status">
      <For each={props.group.capped}>{(w) => <WorkflowStatus store={props.store} nav={props.nav} workflow={w} capped agent={name()} />}</For>
      <For each={props.group.paused}>{(w) => <WorkflowStatus store={props.store} nav={props.nav} workflow={w} capped={false} agent={name()} />}</For>
      <Show when={props.group.held.length}>
        <span>{props.group.held.length} held back{" "}
          <Button variant="link" size="sm" tone="quiet" aria-expanded={props.showHeld} aria-label={`${props.showHeld ? "Hide" : "Show"} the sets held back from ${name()}`} onClick={props.toggleHeld}>{props.showHeld ? "Hide" : "Show"}</Button>
        </span>
      </Show>
    </span>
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
        {causeOf(error())}
        <Show when={fixOf(props.workflow)}>{(page) => <>{" "}<Button variant="link" size="sm" tone="quiet" onClick={() => props.nav.go(page().href.slice(2))}>{page().label}</Button></>}</Show>
      </span>
    )}</Show>
  </>;
}

function Stuck(props: { store: Store; nav: Nav; item: Parameters<typeof StuckCard>[0]["item"] }) {
  const needs = useNeeds();
  const [ref, primary] = usePrimary(cardKey.stuck(props.item));
  return <StuckCard store={props.store} item={props.item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} ref={ref} primary={primary()} done={needs.decided()} />;
}

function FollowUp(props: { store: Store; nav: Nav; item: Parameters<typeof FollowUpCard>[0]["item"] }) {
  const needs = useNeeds();
  const [ref, primary] = usePrimary(cardKey.followUp(props.item));
  return <FollowUpCard store={props.store} item={props.item} today={todayOf(props.store)} open={(id) => props.nav.task(id)} ref={ref} primary={primary()} done={needs.decided()} />;
}

const focusCard = (card: HTMLElement) => {
  card.focus({ preventScroll: true });
  card.scrollIntoView?.({ block: "nearest" });
  flash(card);
};

// A message to another person, sent from this card only.
function Reply(props: { store: Store; nav: Nav; id: string; agent: AgentRef | null }) {
  const needs = useNeeds();
  const action = props.store.ai.actions.get(props.id)!;
  const [ref, primary] = usePrimary(cardKey.changes([action]));
  const { service, draft } = action.reply!;
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [action.id], () => focusCard(card()!));
  const agent = props.agent;
  const of = needs.card();
  return (
    <Suspense>
      <ReplyCard store={props.store} action={action} away={needs.hidden()} primary={primary()} ref={(el) => { ref(el); setCard(el); }} go={(route) => props.nav.go(route)}
        dismiss={(title) => void needs.dismissSet([action], agent, title)}
        sent={(text, url) => needs.addLine({ key: `sent:${props.id}`, agent, text, ...(url && { out: { label: `${draft ? "Open" : "Edit or delete"} in ${service}`, url } }) }, of)} />
    </Suspense>
  );
}

// Focuses `el` when the card it stands for took the focus with it.
const take = (el: HTMLElement) => queueMicrotask(() => {
  const at = document.activeElement;
  if (!at || at === document.body) el.focus();
});

// What was done, in the item's place, with what to open next.
function NextLine(props: { text: string; label: string; go: () => void }) {
  const id = createUniqueId();
  return (
    <p class="needs-done" aria-live="polite">
      <span id={id}>{props.text}</span>
      <Button ref={take} variant="link" size="sm" tone="quiet" aria-describedby={id} onClick={props.go}>{props.label}</Button>
    </p>
  );
}

// "Dismissed “…”" with Undo, in the dismissed item's place.
function DismissedLine(props: { line: Dismissed | undefined }) {
  const needs = useNeeds();
  const id = createUniqueId();
  return (
    <Show when={props.line}>{(line) => (
      <p class="needs-done" data-line={line().key} aria-live="polite">
        <span id={id}>{line().text}
          <Show when={line().link}>{(link) => <>{" "}<Button variant="link" size="sm" onClick={link().go}>{link().label}</Button></>}</Show>
        </span>
        <Show when={line().out}>{(out) => <Button as="a" ref={take} variant="link" size="sm" tone="quiet" href={out().url} target="_blank" rel="noopener noreferrer">{out().label}</Button>}</Show>
        <Show when={line().undo}><Button ref={take} variant="link" size="sm" tone="quiet" aria-describedby={id} onClick={(e: MouseEvent) => void needs.undo(line(), e.detail === 0)}>Undo</Button></Show>
      </p>
    )}</Show>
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
// one row of actions, then the Reviewer's line. In an agent's group the
// heading names the agent, so the card has no source line.
function ProposalCard(props: { store: Store; nav: Nav; actions: AiAction[]; agent: AgentRef | null; alone?: boolean | undefined }) {
  const store = useStore(props.store);
  const now = useNow();
  const needs = useNeeds();
  const key = untrack(() => cardKey.changes(props.actions));
  const [ref, primary] = usePrimary(key);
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
  const title = () => setTitle(props.store, actions());
  const burst = () => !!first().burst_id;
  const asks = () => oldInstruction(first());
  const from = () => first().booking ?? props.agent?.name ?? first().workflow_name ?? first().client ?? "AI";
  // An offer of Auto says why in its title.
  const [card, setCard] = createSignal<HTMLElement>();
  const place = createPlace(CARD, card, () => actions().filter((a) => a.status === "proposed").map((a) => a.id), () => focusCard(card()!));
  // Those that their record's own row on this screen decides are links to it.
  const there = createMemo(() => actions().filter((a) => a.status === "proposed" && place.elsewhere(a.id)));
  const here = createMemo(() => (there().length ? actions().filter((a) => !there().includes(a)) : actions()));
  const explains = () => !first().booking && first().tool !== "workflows_set_level";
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
      if (verb === "reject") await needs.dismissSet(list, props.agent, there().length ? setTitle(props.store, list) : title());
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
  const told = (a: AiAction) => !!a.memory || !a.run_id && !!a.client && (hasDetails(a, props.store) || !!heldReason(a));
  const refused = (a: AiAction) => (store(), props.store.ai.bulks.get(bulkKey)?.failed.find((f) => f.action.id === a.id)?.error);
  // One plain change is its own title; a booking's message or a tuning's
  // instructions still show under it.
  const rows = () => here().length > 1 || (there().length > 0 && here().length > 0) || burst() || !!refused(first()) || !!first().booking || first().tool === "workflows_tune" || first().tool === "notes_add_results" || told(actions()[0]) || timePassed(props.store, actions()[0], now());
  const whyLink = () => (
    <Show when={explains()}>
      <Show when={first().run_id}>
        <Button variant="link" size="sm" tone="quiet" aria-expanded={why()} onClick={() => (failed() ? void refetch() : setWhy(!why()))}>Why?</Button>
      </Show>
      <button type="button" hidden data-key="e" onClick={() => props.nav.ai?.()} />
    </Show>
  );
  return (
    <section class="needs-card needs-set" data-need tabindex="-1" aria-busy={busy()} ref={(el) => { ref(el); setCard(el); }}>
      <Show when={!burst() && (props.alone || !props.agent)}><p class="needs-from">{from()}</p></Show>
      <ChangeSet label={burst() ? burstTitle(actions()) : asks() ? `Still true? ${asks()}` : title()} arrivals={burst() ? "unticked" : undefined} refused={refused} actions={here()} leads={there().length ? <Leads place={place} actions={there()} /> : undefined} busy={busy()} decide={decide} layout="foot" ticks="quiet" kept={needs.ticks(key)} primary={primary()} list={rows()} trailing={whyLink()} passed={(a, at) => timePassed(store(), a, at)}
        verbs={asks() ? { accept: "Remove", dismiss: "Keep" } : isResults(props.actions) ? { accept: "Add to canvas", dismiss: "Discard" } : props.actions.length === 1 && !burst() && title().startsWith("Move ") ? { accept: "Move", dismiss: "Dismiss" } : undefined} buttonsFirst={isResults(props.actions)}
        status={<Show when={why()}>
          <p class="needs-why" classList={{ clamp: wrote() }}>{reason()}</p>
        </Show>}
        item={(a, tick) => (
          <li class="needs-change" data-status={a.status}>{tick}
            <span class="needs-change-text">{(props.actions.length > 1 || burst()) && !a.memory ? changeLine(props.store, a) : null}
              <Show when={refused(a)}>{(why) => <span class="wait-reason">{why()}</span>}</Show>
              <TimePassed store={props.store} action={a} />
              <Show when={told(a)}>
                <Show when={heldReason(a)}>{(reason) => <span class="wait-reason">{reason()}</span>}</Show>
                <div class="ai-args"><ActionArgs store={props.store} action={a} /></div>
              </Show>
              <Show when={first().booking && bookingMessage(a)}>{(text) => <VisitorMessage text={text()} />}</Show>
              <Show when={a.tool === "workflows_tune"}>
                <Show when={tuning(a)}>{(t) => <p class="needs-why">{t().reason}</p>}</Show>
                <InstructionsDiff before={String(a.arguments.before ?? "")} after={String(a.arguments.instructions ?? "")} />
              </Show>
              <Show when={a.tool === "notes_add_results"}><Suspense><BrowserResults cards={resultCards(a)} /></Suspense></Show>
            </span>
          </li>
        )} />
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

// A set the Reviewer held back, opened from its agent's status line: what
// it would change, why it was held, and Restore, which puts it back.
function HeldSet(props: { store: Store; actions: AiAction[] }) {
  const [returning, setReturning] = createSignal(false);
  const back = async () => {
    setReturning(true);
    try { await attempt(() => putBack(props.store, props.actions)); } finally { setReturning(false); }
  };
  return (
    <div class="needs-held">
      <p class="needs-held-title">{setTitle(props.store, props.actions)}</p>
      <p class="needs-review">
        Held back{props.actions[0]?.review?.reason ? `: ${props.actions[0].review.reason}` : ""}{" "}
        <Button variant="link" size="sm" tone="quiet" disabled={returning()} onClick={back}>Restore</Button>
      </p>
    </div>
  );
}

function TalkRows(props: { store: Store; actions: AiAction[]; agent: AgentRef | null; card: string }) {
  const store = useStore(props.store);
  const shown = () => (store(), props.actions.map((a) => props.store.ai.latest(a)).filter((a) => a.status === "proposed"));
  return <For each={shown()}>{(a) => <TalkRow store={props.store} action={a} agent={props.agent} card={props.card} />}</For>;
}

function TalkRow(props: { store: Store; action: AiAction; agent: AgentRef | null; card: string }) {
  const needs = useNeeds();
  const [ref, primary] = usePrimary(props.card);
  const [card, setCard] = createSignal<HTMLElement>();
  const place = createPlace(CARD, card, () => [props.action.id], () => focusCard(card()!));
  return (
    <div class="needs-card needs-small" data-need tabindex="-1" ref={(el) => { ref(el); setCard(el); }}>
      <span class="needs-text">{summaryText(props.action)}</span>
      <Show when={!place.elsewhere(props.action.id)} fallback={<Leads place={place} actions={[props.action]} />}>
      <Button variant={primary() ? "default" : "outline"} size="sm" data-key="a" onClick={() => void needs.accept(`needs:${props.action.id}`, [props.action])}>Add</Button>
      <Dismiss label={summaryText(props.action)} onClick={() => void needs.dismissSet([props.action], props.agent, summaryText(props.action))} />
      </Show>
    </div>
  );
}

// The plain ✕ that dismisses one row.
function Dismiss(props: { label: string; onClick: () => void; children?: JSX.Element }) {
  return <IconButton label={`Dismiss ${props.label}`} size="sm" class="needs-x" data-key="d" onClick={props.onClick}><X size={14} aria-hidden="true" /></IconButton>;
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

// What an answer did: sent, saved with its Undo, or not saved for want of room.
type Answered = boolean | Saved | Unsaved;

const openAbout = (store: Store, nav: Pick<Nav, "go">, about: AskedAbout) => attempt(async () => (await import("../about_you")).openAbout(store, nav, about));

// The text with the first `name` in it as a link.
function Named(props: { text: string; name: string; open: () => void }) {
  const at = () => props.text.indexOf(props.name);
  return <Show when={at() >= 0} fallback={props.text}>{props.text.slice(0, at())}<Button variant="link" onClick={props.open}>{props.name}</Button>{props.text.slice(at() + props.name.length)}</Show>;
}

// A question the AI asked, with its suggested answers as buttons. `id`: the
// run's that asked it. `types`: Reply opens a field here. `gone`: why the
// question no longer waits, while the words typed for it are kept.
function Asked(props: { store: Store; id: string; title: string; from: string; options: string[]; answer: (text: string) => Promise<Answered>; open?: (() => void) | undefined; types?: boolean; about?: AskedAbout | undefined; unsaved?: Unsaved | null | undefined; go?: Pick<Nav, "go">; gone?: string | undefined; typed?: (text: string) => void }) {
  const needs = useNeeds();
  const [ref, primary] = usePrimary(laterKey.question(props.id));
  const [busy, setBusy] = createSignal(false);
  const [unsaved, setUnsaved] = createSignal(untrack(() => props.unsaved) ?? null);
  const words = () => typedReplies.get(props.id)?.text ?? unsaved()?.text ?? "";
  const [typing, setTyping] = createSignal(!!untrack(words));
  // A field that opens by itself doesn't take the focus.
  let pressed = false;
  // Not while an answer is sent: the list can be without its question before
  // the server's answer comes.
  const gone = () => (busy() ? undefined : props.gone);
  const questionId = createUniqueId();
  const send = async (text: string) => {
    setBusy(true);
    const said = needs.decided();
    const { title, id } = props;
    const of = needs.card() ?? (needs.compact() ? "compact" : null);
    try {
      let done: Answered = false;
      if (!await attempt(async () => { done = await props.answer(text); })) return;
      const answered = done as Answered;
      if (typeof answered === "boolean") return said(`Answered ${quoteTitle(title)}`);
      if ("why" in answered) return batch(() => { setUnsaved(answered); setTyping(true); });
      needs.addLine({ key: laterKey.question(id), agent: null, ...answered }, of);
    } finally { setBusy(false); }
  };
  const dismiss = () => {
    const { store, id, title } = props;
    needs.dismissLater(laterKey.question(id), `Dismissed ${quoteTitle(title)}`, () => dismissQuestion(store, id));
  };
  const [card, setCard] = createSignal<HTMLElement>();
  createPlace(CARD, card, () => [questionKey(props.id)], () => setQuestionToShow(props.id));
  const untype = () => { if (gone()) return; setTyping(false); card()!.querySelector<HTMLElement>("[data-key='e']")?.focus(); };
  return (
    <section class="needs-card" data-need data-question={props.id} tabindex="-1" aria-busy={busy()} aria-labelledby={questionId} ref={(el) => { setCard(el); ref(el); }}>
      <p class="needs-from">{props.from} asks</p>
      <p class="needs-question" id={questionId}><Show when={props.about} fallback={props.title}>{(about) => <Named text={props.title} name={about().title} open={() => openAbout(props.store, props.go!, about())} />}</Show></p>
      <Show when={props.about && !props.title.includes(props.about.title)}><p class="needs-why"><Button variant="link" onClick={() => openAbout(props.store, props.go!, props.about!)}>About {props.about!.title}</Button></p></Show>
      <Show when={props.about?.shared}><p class="needs-why">Everyone here can read your answer.</p></Show>
      <Show when={gone()}>{(why) => <p class="needs-why" role="alert">{why()}</p>}</Show>
      <Show when={!gone() && unsaved()}>{(full) => <p class="needs-why" role="alert">Not saved. {full().why}<Show when={full().page}>{(page) => <>{" "}<Button variant="link" onClick={() => props.go!.go(`page/${page()}`)}>Open it</Button></>}</Show></p>}</Show>
      <Show when={!typing() && !gone()} fallback={
        <form class="needs-actions needs-reply" onSubmit={(e) => { e.preventDefault(); const text = String(new FormData(e.currentTarget).get("reply")).trim(); if (text && !busy() && !gone()) void send(text); }}
          onKeyDown={(e) => { if (e.key !== "Escape") return; e.preventDefault(); e.stopPropagation(); untype(); }}>
          <TextField class="needs-reply-field" readOnly={busy()}><TextFieldInput name="reply" maxlength="2000" autocomplete="off" aria-label="Reply" value={words()} onInput={(e: InputEvent & { currentTarget: HTMLInputElement }) => props.typed?.(e.currentTarget.value)} ref={(el: HTMLInputElement) => { if (pressed) queueMicrotask(() => el.focus()); }} /></TextField>
          <Show when={!gone()} fallback={<Button variant="outline" size="sm" onClick={() => dropRemoteQuestion(props.id)}>Discard</Button>}>
            <Button type="submit" size="sm" variant="outline" disabled={busy()}>Send</Button>
            <Button variant="ghost" size="sm" onClick={untype}>Cancel</Button>
          </Show>
        </form>
      }>
        <div class="needs-actions">
          <For each={props.options}>{(option, i) => (
            <Button variant={i() > 0 && needs.compact() ? "ghost" : i() === 0 && primary() ? "default" : "outline"} size="sm" disabled={busy()} data-key={i() === 0 ? "a" : undefined} onClick={() => send(option)}>{option}</Button>
          )}</For>
          <Show when={props.open || props.types}><Button variant="ghost" size="sm" data-key="e" onClick={() => { if (!props.types) return props.open?.(); pressed = true; setTyping(true); }}>Reply</Button></Show>
          <Button variant="ghost" size="sm" disabled={busy()} data-key="d" aria-describedby={questionId} onClick={dismiss}>Dismiss</Button>
        </div>
      </Show>
    </section>
  );
}

// A browser task that waits. It is answered in the browser's own Task tab,
// so the card only opens the task.
function BrowserAsk(props: { store: Store; nav: Nav; item: BrowserNeed }) {
  const [ref, primary] = usePrimary(cardKey.browser(props.item));
  const title = () => props.item.browser.title || "Browser task";
  return (
    <section class="needs-card" data-need tabindex="-1" ref={ref}>
      <p class="needs-from">{title()}</p>
      <For each={props.item.browser.waiting}>{(ask) => <p class="needs-question" data-untrusted="true">{askText(ask)}</p>}</For>
      <p class="needs-why">{stateLine(props.item.browser)}</p>
      <div class="needs-actions">
        <Button variant={primary() ? "default" : "outline"} size="sm" data-key="a" onClick={() => void attempt(async () => { void (await import("./browser_task")).showBrowserTask(props.store, props.nav, props.item.id, title()); })}>Open task</Button>
      </div>
    </section>
  );
}

// An extension's question: Answer turns Today's box to it.
function Offer(props: { store: Store; offer: TrayOffer; today: string }) {
  const needs = useNeeds();
  const [ref, primary] = usePrimary(laterKey.offer(props.offer));
  const host = () => hostFor(props.store) as ExtensionHost;
  const notNow = () => needs.dismissLater(laterKey.offer(props.offer), `Dismissed ${quoteTitle(props.offer.text)}`, async () => host().trayNotNow(props.offer.extensionId, props.offer.id, props.today));
  return (
    <section class="needs-card needs-small" data-need tabindex="-1" data-extension={props.offer.extensionId} ref={ref}>
      <span class="needs-text"><span class="needs-from">{props.offer.extensionName} asks</span> {props.offer.text}</span>
      <Button variant={primary() ? "default" : "outline"} size="sm" data-key="a" onClick={() => setTrayAnswering({ extensionId: props.offer.extensionId, id: props.offer.id })}>Answer</Button>
      <IconButton label="Not now" size="sm" class="needs-x" data-key="d" onClick={notNow}><X size={14} aria-hidden="true" /></IconButton>
      <MoreMenu label={`${props.offer.extensionName} questions`} actions={[{ label: "Stop asking", run: () => host().trayStop(props.offer.extensionId) }]} />
    </section>
  );
}

// Small suggestions of one kind, three at a time, with "Add 4" and Dismiss
// all for every waiting one. One added or filed shows `done` and Undo in its place; one
// dismissed shows a Dismissed line with Undo until the tab is left.
function Group<T>(props: {
  title: string;
  items: T[];
  keyOf: (item: T) => string;
  label: (item: T) => string;
  detail: (item: T) => string;
  // Opens what the detail names, when there is something to open.
  open?: (item: T) => (() => void) | undefined;
  done: (item: T) => string | null;
  add: (item: T) => Promise<unknown>;
  dismiss: (item: T) => Promise<unknown>;
  undo?: (item: T) => Promise<unknown>;
  // Beside `done` in place of Undo, for an action that can't be undone.
  next?: { label: string; go: (item: T) => void };
  // The item's action when it is not Add; such a group has no "all" actions.
  action?: string;
  only?: string | undefined;
}) {
  const needs = useNeeds();
  const [all, setAll] = createSignal(false);
  const listed = () => (needs.compact() ? props.items.filter((i) => needs.shows(props.keyOf(i))) : props.items);
  const shown = () => (all() || needs.compact() ? listed() : listed().slice(0, SHOWN));
  const waiting = (item: T) => !props.done(item) && !laterDismissed().has(props.keyOf(item));
  const pending = () => props.items.filter(waiting);
  const dismiss = (item: T) => needs.dismissLater(props.keyOf(item), `Dismissed ${quoteTitle(props.label(item))}`, () => props.dismiss(item));
  const add = async (item: T) => {
    const said = needs.decided(true);
    if (!(await attempt(() => props.add(item)))) return;
    // What it was called is read now, as the item is gone after Undo.
    const now = props.items.find((i) => props.keyOf(i) === props.keyOf(item));
    const text = now && props.done(now);
    if (text) said(text, props.undo && (() => props.undo!(now)));
  };
  const row = (item: T) => <GroupRow card={props.keyOf(item)} label={props.label(item)} detail={props.detail(item)} open={props.open?.(item)} action={props.action ?? "Add"} add={() => void add(item)} dismiss={() => dismiss(item)} />;
  if (props.only) {
    const item = props.items.find((i) => props.keyOf(i) === props.only)!;
    return <section aria-label={props.title}>{row(item)}</section>;
  }
  return (
    <Show when={listed().length}>
      <section class="needs-group" aria-label={props.title}>
        <div class="needs-group-head">
          <h2>{props.title}</h2>
          <Show when={!props.action && pending().length > 1}>
            <Button variant="ghost" size="sm" onClick={() => attempt(async () => { for (const item of pending()) await props.add(item); })}>Add {pending().length}</Button>
            <Button variant="ghost" size="sm" onClick={() => { for (const item of pending()) dismiss(item); }}>Dismiss all</Button>
          </Show>
        </div>
        <For each={shown()}>{(item) => (
          <Show when={!laterDismissed().has(props.keyOf(item))} fallback={<DismissedLine line={needs.lines().find((l) => l.key === props.keyOf(item))} />}>
            <Show when={props.done(item)} fallback={row(item)}>{(text) => (
              <Show when={props.next} fallback={
                <p class="needs-done" aria-live="polite">
                  <span>{text()}</span>
                  <Button variant="link" size="sm" tone="quiet" onClick={() => attempt(async () => { await props.undo?.(item); needs.unplace(); })}>Undo</Button>
                </p>
              }>{(next) => <NextLine text={text()} label={next().label} go={() => next().go(item)} />}</Show>
            )}</Show>
          </Show>
        )}</For>
        <Show when={!all() && props.items.length > SHOWN}>
          <Button variant="link" size="sm" tone="quiet" class="needs-more" onClick={() => setAll(true)}>Show {props.items.length - SHOWN} more</Button>
        </Show>
      </section>
    </Show>
  );
}

function GroupRow(props: { card: string; label: string; detail: string; open?: (() => void) | undefined; action: string; add: () => void; dismiss: () => void }) {
  const [ref, primary] = usePrimary(props.card);
  return (
    <div class="needs-card needs-small" data-need tabindex="-1" ref={ref}>
      <span class="needs-text">
        {props.label}
        <Show when={props.detail && props.detail.trim().toLowerCase() !== props.label.toLowerCase()}>
          <Show when={props.open} fallback={<span class="needs-detail">{props.detail}</span>}>{(open) => (
            <Button variant="link" size="sm" tone="quiet" class="needs-open" aria-label={`${props.detail}, open the note`} onClick={() => open()()}>{props.detail}</Button>
          )}</Show>
        </Show>
      </span>
      <Button variant={primary() ? "default" : "outline"} size="sm" data-key="a" aria-label={`${props.action} ${props.label}`} onClick={props.add}>{props.action}</Button>
      <Dismiss label={props.label} onClick={props.dismiss} />
    </div>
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
            <ChevronRight class="needs-chevron" size={14} aria-hidden="true" />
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
