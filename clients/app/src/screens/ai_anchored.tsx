import { createEffect, createSignal, createUniqueId, For, on, onCleanup, Show, type JSX, type Signal } from "solid-js";
import { ChevronDown, ChevronUp, Crosshair, MessageSquare } from "lucide-solid";
import { addText, Composer } from "~/ui/composer";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { safeEdges } from "~/ui/safe_edges";
import { cn } from "~/lib/utils";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Place, Thread } from "../ai_session";
import { draftOf, hasDraft } from "../ai_drafts";
import { motionOff } from "../eink";
import { hasContent, mergeContext, routeHasText, sameRoute } from "../ai_session";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import { keepFocus } from "../keep_focus";
import { askedFrom, focusScreen } from "../focus_return";
import { describe } from "./ai_bar";
import { AnswerHead, Sealed, ThreadBody } from "./ai_answer";
import { sealedNotes, TextSent } from "./text_sent";
import { REF_KEYS } from "../ai_refs";
import { screenContext } from "../screen_context";
import { placedViews } from "../extensions/placed";
import { screenName } from "./workspace";
import { attrIs, BLOCKS, contextAt, findWords, type Pointed, type Words } from "../point_context";
import "../styles/ai_anchored.css";

// The AI on wide windows (restored by the owner on 2026-12-19): a small ask
// pill; each thread is a card placed next to what it changed or was asked
// about, with lines to each of those. Cards follow their targets until
// dragged. Dragging the ⌖ of a card or the pill onto anything on any screen
// starts a thread about that thing. Narrow windows use the answer card
// above the composer (ai_answer.tsx).

type Navigate = Pick<Nav, "go" | "task" | "page">;
// `point` opens a thread beside the records given.
// `again` is true for Ctrl+J, which closes an empty card about the same record.
// `ask` sends a question typed in the header's search field, its card hung
// under the field.
// `focus` can also put a prepared question in the pill's field, unsent.
// `closeOpen` closes or focuses the open card, and answers whether there was one.
// `reply` puts the cursor in a thread's card, and answers false when that card
// is not open on this screen.
export type Register = (focus: (prepared?: string) => void, point: (targets: Pointed[], again?: boolean) => void, ask: (text: string, field: Element, said: boolean) => void, closeOpen: () => boolean, reply: (thread: string) => boolean) => void;

// Every AI surface carries `data-ai-ui`: the shell keeps its shortcuts out
// of them, and dropping a new thread never lands on one.
const outsideAi = (el: Element | null) => !!el && !el.closest("[data-ai-ui]");

// A pane shown full screen covers everything outside it.
const fullPane = () => document.querySelector<HTMLElement>(".workspace .leaf.full");
const uncovered = (els: Iterable<Element>, pane: Element | null = fullPane()) => (pane ? [...els].filter((e) => pane.contains(e)) : [...els]);

// One line to type in. Enter sends once, clearing the field straight away;
// a send that fails puts the text back if nothing new was typed. While the
// thread is busy a send is queued. Escape is the caller's; when it leaves
// focus nowhere, focus goes back to where Ctrl+J was pressed, else to where it
// was before the field. `line`: whether the field says that
// highlighted text goes too (text_sent.tsx); `send` gets it as it was then.
function AskField(props: { placeholder: string; busy: boolean; text: Signal<string>; describedby: string; line: boolean; send: (text: string, said: boolean) => Promise<boolean>; onEscape?: () => void; ref?: (el: HTMLTextAreaElement) => void; label?: string; tools?: JSX.Element; end?: JSX.Element; class?: string }) {
  let opener: HTMLElement | null = null;
  const escape = () => {
    props.onEscape?.();
    const at = document.activeElement;
    if (at && at !== document.body) return;
    const back = askedFrom();
    if (back) back();
    else if (opener?.isConnected) opener.focus();
  };
  const field = (el: HTMLTextAreaElement) => {
    el.addEventListener("focus", (e) => {
      const from = e.relatedTarget;
      if (from instanceof HTMLElement && !el.closest("[data-ai-ui]")?.contains(from)) opener = from;
    });
    props.ref?.(el);
  };
  let said = false;
  return (
    <Composer class={cn("ai-ask", props.class)} placeholder={props.placeholder} label={props.label || "Ask AI"} busy={props.busy} text={props.text} describedby={props.describedby}
      onStart={() => { said = props.line; }} onSend={(text) => props.send(text.trim(), said)} onEscape={props.onEscape && escape} ref={field} tools={props.tools} end={props.end} />
  );
}

const CARD_GAP = 28;
const EDGE = 12;
const MAX_WIRES = 8;
// How far the pointer moves before a press on a knob counts as a drag.
const DRAG_START = 5;
const KNOB_HINT_KEY = "aquamarine.ai-knob-hint-shown";
// Between two cards, and between a card and what it steps past.
const STEP = 8;
// Under the cards: the folded pill.
const PILL_ROOM = 80;
const MIN_CARD_HEIGHT = 200;
const HEAD_HEIGHT = 30;
// Makes a spot over something a card is about the last choice.
const COVERS = 10_000;
// The same for the calendar's row of days, which is covered before a target is.
const COVERS_DAYS = COVERS / 4;
// How much further up counts than sideways for a folded card's head, so that
// it goes left along the bottom before it goes to the top.
const HEAD_CLIMB = 4;
const FLASH_MS = 300;
// The `data-ref` kind of the records each tool family changes.
const RECORD_KIND: Record<string, string> = { tasks: "task", events: "event", notes: "page" };
const STACK_SHOWN = 2;
const PILL_PLACE = ["--ai-pill-bottom", "--ai-pill-right", "--ai-pill-width"];

type Box = { x: number; y: number; w: number; h: number };
// Where `el` is drawn, for finding it after a reload: its pane, and its
// place among the pane's blocks of text (-1 for the pane itself).
function placeOf(el: Element): Place | undefined {
  const leaf = el.closest<HTMLElement>(".leaf");
  if (!leaf) return undefined;
  const { route, kind } = leaf.dataset;
  const pane = leaf.matches(".main-leaf") ? ".leaf.main-leaf" : route && !routeHasText(route) ? `.leaf${attrIs("data-route", route)}` : `.leaf${attrIs("data-kind", kind ?? "")}`;
  return { pane, block: [...leaf.querySelectorAll(BLOCKS)].indexOf(el) };
}
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
const boxOf = (r: DOMRect): Box => ({ x: r.left, y: r.top, w: r.width, h: r.height });
type Area = { left: number; top: number; right: number; bottom: number };
type Size = { w: number; h: number; stack: number };
type Soft = Box & { cost: number };

// The spot nearest `at` where a card fits in `area` clear of `taken`, and off
// the `soft` boxes if it can be. Such a spot always touches the edge of
// something, so only those are tried. `stack` is how far the earlier
// messages reach above the card.
function freeSpot(at: { x: number; y: number }, { w, h, stack }: Size, area: Area, taken: Box[], soft: Soft[], climb = 0) {
  const xs = new Set([Math.min(Math.max(at.x, area.left), area.right - w), area.left, area.right - w]);
  const ys = new Set([Math.min(Math.max(at.y, area.top + stack), area.bottom - h), area.top + stack, area.bottom - h]);
  for (const b of [...taken, ...soft]) {
    xs.add(b.x - STEP - w).add(b.x + b.w + STEP);
    ys.add(b.y - STEP - h).add(b.y + b.h + STEP + stack);
  }
  let best: { x: number; y: number; covers: boolean } | undefined;
  let cost = Infinity;
  for (const x of xs) for (const y of ys) {
    if (x < area.left || x + w > area.right || y - stack < area.top || y + h > area.bottom) continue;
    const away = climb ? Math.abs(x - at.x) + climb * Math.abs(y - at.y) : Math.hypot(x - at.x, y - at.y);
    if (away >= cost) continue;
    const box = { x, y: y - stack, w, h: h + stack };
    if (taken.some((b) => overlaps(b, box))) continue;
    const over = soft.reduce((sum, b) => (overlaps(b, box) ? sum + b.cost : sum), 0);
    if (away + over < cost) { best = { x, y, covers: over >= COVERS }; cost = away + over; }
  }
  return best;
}

// What a card must not cover: an open change-mark popover (note_marks.tsx),
// the page's title row, Today's tabs, the bar that adds all proposed changes
// and the write box. `days` is the calendar's row of days, which it covers only
// when there is no other spot.
function pageBoxes(vh: number, pane: Element | null) {
  const all = (selector: string) => uncovered(document.querySelectorAll(selector), pane);
  const pop = document.querySelector(".mark-pop")?.getBoundingClientRect();
  const heads = new Set(all(".content h1").filter((h) => !h.closest(".prose")).map((h) => h.closest(".content header") ?? h));
  const titles = [...heads, ...all(".content .tab-row, .content .ai-proposal-bar")].map((h) => boxOf(h.getBoundingClientRect())).filter((b) => b.w > 1 && b.h > 1 && b.y + b.h > 0 && b.y + b.h < vh / 2);
  const composer = all(":is(.today-tray, .ai-chat) .composer, .today-tray > .ai-answer, .calendar-proposals .ai-proposal-bar").map((c) => boxOf(c.getBoundingClientRect())).filter((b) => b.w && b.y < vh);
  const days = all(".content .calendar-page .week").flatMap((week) => {
    const row = week.querySelector(":scope > .head")?.getBoundingClientRect();
    const { left, width } = week.getBoundingClientRect();
    return row?.height ? [{ x: left, y: row.top, w: width, h: row.height, cost: COVERS_DAYS }] : [];
  });
  return { pop: pop?.width ? [{ x: pop.left - EDGE, y: pop.top - EDGE, w: pop.width + 2 * EDGE, h: pop.height + 2 * EDGE }] : [], titles, composer, days };
}

type View = "folded" | "hidden" | undefined;

export function AnchoredAi(props: { store: Store; nav: Navigate; route: () => string; full: boolean; register: Register; onExpand: (thread: string) => void }) {
  const store = useStore(props.store);
  const ai = () => store().ai;
  const context = () => screenContext(props.route());
  const cards = new Map<string, HTMLElement>();
  const moved = new Map<string, { x: number; y: number }>();
  const anchors = new Map<string, Element>();
  const wordsOf = new Map<string, Words>();
  // Where each card was last put, and what it was last pointed at.
  const placed = new Map<string, { x: number; y: number }>();
  const found = new Map<string, { key: string; els: Element[] }>();
  // Where each card settled beside its targets, kept until there are more of
  // them or the window changes, so accepting a change doesn't move the card.
  // `el` is the target it scrolls with, last seen at `left`, `top`.
  const settled = new Map<string, { x: number; y: number; key: string; count: number; el: Element; left: number; top: number }>();
  // Each card's size while open, to tell whether a folded one fits again.
  const full = new Map<string, Size>();
  // Each card's size while folded, which depends on its title and on touch.
  const heads = new Map<string, Size>();
  // The screen each thread was asked on.
  const homes = new Map<string, string>();
  const [views, setViews] = createSignal<Record<string, View>>({}, { equals: (a, b) => JSON.stringify(a) === JSON.stringify(b) });
  // The thread from another screen opened on this one.
  const [opened, setOpened] = signalPer(props.route, "");
  // The one thread from another screen that shows here.
  const [strayId, setStrayId] = createSignal("");
  // Where that card is dragged to is kept in `moved` apart from its place on
  // its own screen.
  const awayKey = (id: string) => `away:${id}`;
  const spotKey = (id: string) => (strayId() === id ? awayKey(id) : id);
  const shown = () => ai().threads.filter((t) => hasContent(t) && !t.closed && t.id !== ai().chatId && t.id !== ai().boxId);
  let pill: HTMLTextAreaElement | undefined;
  let wires!: SVGSVGElement;
  let ghost: SVGPathElement | null = null;
  let dropEl: Element | null = null;

  // The open field sits bottom right. It moves up off any bar under it, such
  // as Today's write box (whose width it then takes) or a canvas's zoom
  // control and pen tools; those carry data-bottom-chrome.
  let box: HTMLDivElement | undefined;
  // The write box it is lined up with gets its own width a moment after its
  // pane does.
  let under: Element | null = null;
  const sized = typeof ResizeObserver === "function" ? new ResizeObserver(() => lift()) : undefined;
  onCleanup(() => sized?.disconnect());
  const lift = () => {
    if (!box) return;
    for (const p of PILL_PLACE) box.style.removeProperty(p);
    if (!box.matches(":focus-within, :has(textarea:not(:placeholder-shown))")) return;
    const r = box.getBoundingClientRect();
    let top = Infinity;
    let right = -Infinity;
    let composer: DOMRect | undefined;
    for (const bar of uncovered(document.querySelectorAll("[data-bottom-chrome], .today-tray, .ai-chat, .calendar-proposals .ai-proposal-bar"))) {
      // Today's tray is a whole column on wide screens; only its box is low.
      const write = bar.querySelector(".composer");
      const own = write?.getBoundingClientRect();
      const b = own ?? bar.getBoundingClientRect();
      if (!b.width || b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= innerHeight) continue;
      top = Math.min(top, b.top);
      right = Math.max(right, b.right);
      if (own && !composer) {
        composer = own;
        if (under !== write) {
          sized?.disconnect();
          sized?.observe((under = write!));
        }
      }
    }
    if (top === Infinity) return;
    // Lined up with the box or bar it sits on.
    box.style.setProperty("--ai-pill-bottom", `${Math.round(innerHeight - top + 8)}px`);
    box.style.setProperty("--ai-pill-right", `${Math.round(innerWidth - (composer?.right ?? right))}px`);
    if (composer) box.style.setProperty("--ai-pill-width", `${Math.round(composer.width)}px`);
  };
  addEventListener("resize", lift);
  onCleanup(() => removeEventListener("resize", lift));
  // Other bars are under the field once a pane goes full screen or back.
  createEffect(on(() => props.full, lift, { defer: true }));

  // The knob's job is said once per device, the first time the pill gets focus.
  const [knobHint, setKnobHint] = createSignal(false);
  const [pillUsed, setPillUsed] = createSignal(false);
  const pillText = createSignal("");
  const pillSentId = createUniqueId();
  const pillSealed = sealedNotes(props.store, () => (pillUsed() || !!pillText[0]().trim()) && !!context().selection);
  const knobHintOnce = () => {
    try {
      if (localStorage.getItem(KNOB_HINT_KEY)) return;
      localStorage.setItem(KNOB_HINT_KEY, "1");
    } catch {
      return;
    }
    setKnobHint(true);
  };

  // A message from the pill starts a thread of its own, pointed at the
  // first record selected, if any. The cursor then goes to that thread's card,
  // so that the next message goes on with it.
  async function ask(text: string, said: boolean) {
    const now = context();
    const kind = Object.keys(REF_KEYS).find((k) => now[REF_KEYS[k]]?.length);
    const ref = kind ? `${kind}:${now[REF_KEYS[kind]]![0]}` : null;
    const thread = props.store.ai.branch({ anchor: ref ? attrIs("data-ref", ref) : undefined, route: props.route() });
    const sent = props.store.ai.ask(text, now, thread.id, undefined, said);
    // Words typed in the pill meanwhile keep the cursor there.
    const go = () => { if (pill && document.activeElement === pill && !pill.value) reply(thread.id); };
    requestAnimationFrame(go);
    const taken = await sent;
    if (taken) requestAnimationFrame(go);
    return taken;
  }

  // Elements are looked up again only after the store changes, one of them
  // leaves the page or a pane goes full screen or back, not every frame.
  let version = 0;
  let pane: HTMLElement | null = null;
  createEffect(on(store, () => version++));
  const targetsOf = (t: Thread): Element[] => {
    let held = anchors.get(t.id);
    // A note's block the editor drew anew is found again by its words.
    const words = held && !held.isConnected ? wordsOf.get(t.id) : undefined;
    const again = words && findWords(words)?.block;
    if (again) anchors.set(t.id, (held = again));
    const key = `${version}|${t.anchor || ""}|${t.runs.map((r) => r.id).join(",")}`;
    const cached = found.get(t.id);
    if (cached && cached.key === key && (!held || held.isConnected) && cached.els.every((e) => e.isConnected)) return held?.isConnected ? [held, ...cached.els.filter((e) => e !== held)] : cached.els;
    const content = document.querySelector(".content") || document.body;
    // A record's row in the sidebar is never a target: a card there sits
    // far from the change, so without one in the page it waits by the pill.
    // One that a full screen pane covers counts only when that pane has none.
    const first = (els: Element[]) => uncovered(els, pane)[0] ?? els[0];
    const onPage = (selector: string) => first([...document.querySelectorAll(selector)].filter((e) => outsideAi(e) && !e.closest(".side")));
    const inContent = (selector: string) => first([...content.querySelectorAll(selector)]);
    const out: Element[] = [];
    if (held?.isConnected) out.push(held);
    // Words changed in a note that is still open point at nothing.
    else if (t.place && !words?.root.isConnected) {
      const pane = document.querySelector(t.place.pane);
      const block = pane?.querySelectorAll(BLOCKS)[t.place.block];
      // The pane itself until its text is drawn.
      if (block) anchors.set(t.id, (held = block));
      if (block || pane) out.push(block ?? pane!);
    } else if (t.anchor) {
      const el = onPage(t.anchor);
      if (el) out.push(el);
    }
    for (const selector of t.also || []) {
      if (out.length >= MAX_WIRES) break;
      const el = onPage(selector);
      if (el && !out.includes(el)) out.push(el);
    }
    outer: for (const run of t.runs) for (const action of run.actions) {
      if (out.length >= MAX_WIRES) break outer;
      // An accepted change points at the record it made in place of its preview.
      const a = props.store.ai.latest(action);
      const kind = RECORD_KIND[a.tool.split("_")[0]];
      const id = a.result?.id || (a.tool.endsWith("_update") ? a.arguments.id : undefined);
      const el = inContent(attrIs("data-ai-action", a.id))
        || (a.status === "applied" && kind && typeof id === "string" ? inContent(attrIs("data-ref", `${kind}:${id}`)) : null);
      if (el && outsideAi(el) && !out.includes(el)) out.push(el);
    }
    found.set(t.id, { key, els: out.filter((e) => e !== held) });
    return out;
  };

  // Beside the targets, else below them, else above.
  function place(rects: DOMRect[], w: number, h: number, area: Area) {
    const u = rects.reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    let x = u.right + CARD_GAP, y = u.top - 8;
    if (x + w > area.right) x = u.left - CARD_GAP - w;
    if (x < area.left) {
      x = Math.max(u.left, area.left);
      y = u.bottom + CARD_GAP / 2;
      if (y + h > area.bottom) { x = u.right - w; y = u.top - CARD_GAP / 2 - h; }
    }
    return { x, y };
  }

  // Whether the thread's own screen is showing, in any pane.
  const isHome = (t: Thread) => {
    const home = homes.get(t.id) ?? (t.route || props.route());
    homes.set(t.id, home);
    return sameRoute(props.store, props.route(), home)
      || [...document.querySelectorAll<HTMLElement>(".leaf[data-route]")].some((leaf) => leaf.offsetWidth && sameRoute(props.store, leaf.dataset.route!, home));
  };

  const curve = (x1: number, y1: number, x2: number, y2: number) => {
    const k = Math.max(30, Math.abs(x2 - x1) / 2), s = x2 >= x1 ? 1 : -1;
    return `M${x1},${y1} C${x1 + k * s},${y1} ${x2 - k * s},${y2} ${x2},${y2}`;
  };

  // Places every card and draws its lines, each frame while any is open.
  // Everything is measured first, then written, and only what changed.
  let raf = 0;
  const drawn = { d: "", dashed: "", dots: "" };
  function frame() {
    try {
      layout();
    } finally {
      raf = requestAnimationFrame(frame);
    }
  }
  function layout(again = false) {
    const vw = window.innerWidth, vh = window.innerHeight;
    const now = fullPane();
    if (now !== pane) { pane = now; version++; }
    const threads = shown();
    const away = threads.filter((t) => !isHome(t));
    for (const t of away) settled.delete(t.id);
    // Of the threads from other screens, one stays, by the pill; the rest are
    // on their own screens and in the history.
    const active = props.store.ai.thread;
    const stray = away.includes(active) ? active : away.at(-1);
    const measured = threads.flatMap((t) => {
      const el = cards.get(t.id);
      if (!el || (t !== stray && away.includes(t))) return [];
      if (el.dataset.folded !== undefined) heads.set(t.id, { w: el.offsetWidth, h: el.offsetHeight, stack: 0 });
      else if (!el.hidden) full.set(t.id, { w: el.offsetWidth, h: el.offsetHeight, stack: el.querySelector<HTMLElement>(".ai-card-stack")?.offsetHeight || 0 });
      const targets = t === stray ? [] : targetsOf(t);
      const lines = uncovered(targets, pane).map((e) => ({ el: e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw);
      const size = full.get(t.id) ?? { w: el.offsetWidth, h: el.offsetHeight, stack: 0 };
      const key = t === stray ? awayKey(t.id) : t.id;
      return [{ t, el, targets, lines, rects: lines.map((l) => l.r), ...size, key, pin: t === stray && opened() !== t.id ? undefined : moved.get(key), x: 0, y: 0 }];
    });

    const bar = pill?.isConnected ? pill.closest(".ai-pill-ask")?.getBoundingClientRect() : undefined;
    const side = pane ? undefined : document.querySelector(".side")?.getBoundingClientRect();
    const head = (pane ? pane.querySelector(":scope > :is(.leaf-head, .tabs)") : document.querySelector(".app-head"))?.getBoundingClientRect();
    const { pop, titles, composer, days } = pageBoxes(vh, pane);
    const safe = safeEdges();
    const area: Area = {
      left: side && side.width && side.right > 0 && side.right < vw / 2 ? side.right + EDGE : EDGE + safe.left,
      top: Math.max(EDGE, head && head.width && head.bottom < vh / 2 ? head.bottom + STEP : 0),
      right: vw - EDGE - safe.right,
      bottom: vh - PILL_ROOM - safe.bottom
    };
    // A card is never taller than the room between the title and a write box
    // that runs across the page, so it can sit clear of both.
    const low = composer.filter((b) => b.w > vw / 2).map((b) => b.y - STEP);
    const room = Math.max(MIN_CARD_HEIGHT, Math.min(area.bottom, ...low) - Math.max(area.top, ...titles.map((b) => b.y + b.h + STEP)));

    // The spot a card asks for: where it was dragged, under the search field,
    // beside its targets, or by the pill when it is folded, those scrolled away
    // or covered, or there are none yet. One whose targets went stays where it was.
    const wanted = (m: (typeof measured)[number], w: number, h: number, shut: boolean) => {
      const { t, rects } = m;
      if (m.pin) return m.pin;
      if (!shut && rects.length && t.hung) return { x: rects[0]!.left, y: rects[0]!.bottom + 6 };
      if (!shut && rects.length) return beside(m, h, area, `${vw} ${vh} ${area.left}`);
      const last = shut || t === stray || m.targets.length ? undefined : placed.get(t.id);
      return last ?? (bar ? { x: bar.left + bar.width / 2 - w / 2, y: bar.top - CARD_GAP / 2 - h } : { x: area.right - w, y: area.bottom - h });
    };
    // A card being dragged keeps the spot under the pointer and the others
    // step aside. Then the oldest go first, so a new card doesn't move them.
    const dragged = [...moved.keys()].reverse();
    const order = [...dragged.flatMap((key) => measured.filter((m) => m.pin && m.key === key)), ...measured.filter((m) => !m.pin && m.t.hung), ...measured.filter((m) => !m.pin && !m.t.hung)];
    const folded = new Set(order.filter((m) => m.t === stray && opened() !== m.t.id));
    // An extension's whole page is a target too, and can't be stepped past.
    const frames = placedViews(props.store).map((v) => v.frame);
    // Above the title are the page's tabs and toolbar.
    const top = Math.max(area.top, ...titles.map((b) => b.y + b.h));
    const toolbar: Soft = { x: 0, y: 0, w: vw, h: top, cost: COVERS };
    // Folded cards count too, so that folding one doesn't leave its record free
    // to be covered.
    const targets = order.flatMap((o) => o.lines.filter((l) => !frames.some((f) => f === l.el)).map((l): Soft => ({ ...boxOf(l.r), cost: COVERS })));
    // Whether no card covers another, the page's own controls or a target.
    const arrange = () => {
      const taken: Box[] = [];
      let fits = true;
      // Folded ones take what is left, so a head in the middle of the page
      // doesn't fold another card.
      for (const m of [...order.filter((o) => !folded.has(o)), ...order.filter((o) => folded.has(o))]) {
        const shut = folded.has(m);
        const size: Size = shut ? heads.get(m.t.id) ?? { w: m.w, h: HEAD_HEIGHT, stack: 0 } : m;
        const { w, h, stack } = size;
        const own = !m.pin && (shut || !(m.t.hung && m.rects.length));
        const at = wanted(m, w, h, shut);
        const within = own ? area : { ...area, left: EDGE + safe.left, top: EDGE + safe.top };
        const free = (others: Box[]) => freeSpot(at, size, within, [...others, ...(m.pin ? [] : pop), ...(own ? [...titles, ...composer] : [])], own ? [...targets, ...days, ...(shut ? [toolbar] : [])] : [], shut ? HEAD_CLIMB : 0);
        const spot = free(taken);
        // Folding the others doesn't help when the card in use covers a target even alone.
        if (!spot || (!shut && spot.covers && !(m.t === active && free([])?.covers))) fits = false;
        m.x = Math.round(spot?.x ?? Math.min(Math.max(at.x, within.left), within.right - w));
        m.y = Math.round(spot?.y ?? Math.max(Math.min(at.y, within.bottom - h), within.top + stack));
        taken.push({ x: m.x - STEP / 2, y: m.y - stack - STEP / 2, w: w + STEP, h: h + stack + STEP });
      }
      return fits;
    };
    // With no room for all of them, the oldest fold to their heads. The one in
    // use never does.
    while (!arrange()) {
      const oldest = [...order.filter((m) => !m.pin), ...order.filter((m) => m.pin)].find((m) => m.t !== active && !folded.has(m));
      if (!oldest) break;
      folded.add(oldest);
    }

    let d = "", dashed = "", dots = "";
    // A line to a block with a change mark ends at the mark.
    const markDots = [...document.querySelectorAll(".marks-layer .mark-dot")].map((e) => e.getBoundingClientRect());
    const byId = new Map<string, Box>();
    for (const m of measured) {
      const { t, w, x, y } = m;
      if (!m.pin && !folded.has(m) && m.rects.length) placed.set(t.id, { x, y });
      if (!folded.has(m)) byId.set(t.id, { x, y, w, h: m.h });
      const transform = `translate(${x}px, ${y}px)`;
      if (m.el.style.transform !== transform) m.el.style.transform = transform;
      const height = `${Math.round(room - m.stack)}px`;
      if (m.el.style.getPropertyValue("--ai-card-room") !== height) m.el.style.setProperty("--ai-card-room", height);
      // An extension's page that shows the changes among its entries gets no line.
      if (!t.hung && !folded.has(m)) for (const { el, r } of m.lines) {
        if (frames.some((f) => f === el)) continue;
        const right = r.left + r.width / 2 > x + w / 2;
        const x1 = right ? x + w : x, y1 = y + 18;
        const mark = right ? undefined : markDots.find((m) => m.left >= r.right && m.left - r.right < 48 && m.top + m.height / 2 >= r.top && m.top + m.height / 2 <= r.bottom);
        const x2 = mark ? mark.right - 6 : right ? r.left : r.right, y2 = mark ? mark.top + mark.height / 2 : r.top + Math.min(r.height / 2, 12);
        d += curve(x1, y1, x2, y2);
        dots += `M${x2 - 2.5},${y2}a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0`;
      }
    }
    for (const t of threads) {
      const child = byId.get(t.id), parent = t.parent ? byId.get(t.parent) : undefined;
      if (child && parent) dashed += curve(parent.x + parent.w, parent.y + parent.h / 2, child.x, child.y + 18);
    }
    draw(d, dashed, dots);
    const before = views();
    setStrayId(stray?.id ?? "");
    setViews(Object.fromEntries([...away.map((t) => [t.id, "hidden"]), ...measured.map((m) => [m.t.id, folded.has(m) ? "folded" : undefined])]) as Record<string, View>);
    // A card that just folded or opened has its new size only now.
    if (!again && views() !== before) layout(true);
  }

  // Beside the targets, as worked out when they were first drawn. After that
  // the card only follows them as the page scrolls.
  function beside(m: { t: Thread; w: number; targets: Element[]; lines: { el: Element; r: DOMRect }[]; rects: DOMRect[] }, h: number, area: Area, key: string) {
    const kept = settled.get(m.t.id);
    const count = m.targets.length;
    if (kept?.el.isConnected) {
      const r = kept.el.getBoundingClientRect();
      if (r.width) {
        kept.x += r.left - kept.left;
        kept.y += r.top - kept.top;
        [kept.left, kept.top] = [r.left, r.top];
      }
    } else if (kept) {
      // An accepted change's preview gave way to the record it made.
      kept.el = m.lines[0]!.el;
      [kept.left, kept.top] = [m.rects[0]!.left, m.rects[0]!.top];
    }
    if (kept && kept.key === key && kept.count >= count && !m.rects.some((r) => overlaps(boxOf(r), { x: kept.x, y: kept.y, w: m.w, h }))) return kept;
    const at = place(m.rects, m.w, h, area);
    settled.set(m.t.id, { ...at, key, count, el: m.lines[0]!.el, left: m.rects[0]!.left, top: m.rects[0]!.top });
    return at;
  }

  const isOpen = (t: Thread) => !views()[t.id] && cards.has(t.id);
  const openCard = () => {
    const open = shown().filter(isOpen);
    return open.find((o) => o.id === ai().thread.id) ?? open.at(-1);
  };
  const reply = (id: string) => {
    const t = shown().find((o) => o.id === id);
    if (!t || !isOpen(t)) return false;
    cards.get(id)!.querySelector<HTMLElement>(":scope > .ai-ask textarea")?.focus();
    return true;
  };
  // Closes the open card, the one in use first. One with unsent text gets the
  // focus instead. Answers false when no card is open on this screen.
  const closeOpen = () => {
    const t = openCard();
    if (!t) return false;
    const card = cards.get(t.id)!;
    if (card.querySelector<HTMLTextAreaElement>(":scope > .ai-ask textarea")?.value.trim()) card.focus();
    else props.store.ai.close(t.id);
    return true;
  };
  // Escape with nothing focused, or in a page's write box, closes the open
  // card, as it does from inside one, unless a handler of the page took the key.
  let wasLoose = false;
  const escapeCard = (e: KeyboardEvent) => {
    // Solid runs the page's own handlers on the document as well, so one that
    // stopped the key stopped only what comes after the document.
    if (e.key === "Escape" && !e.defaultPrevented && !e.cancelBubble && wasLoose && closeOpen()) e.preventDefault();
  };
  // On the document, so that the card goes before what lies in the page under
  // it, such as Autoplan's blocks, which listen on the window. Added again on
  // each press, so that it runs after the document's listeners that a screen
  // added since.
  const armEscape = (e: KeyboardEvent) => {
    if (e.key !== "Escape") return;
    const at = document.activeElement;
    wasLoose = (!at || at === document.body || at.matches(".today-tray:not(.docked) .composer textarea")) && !document.querySelector("dialog[open], [role=dialog]:not([data-nonmodal])");
    document.removeEventListener("keydown", escapeCard);
    document.addEventListener("keydown", escapeCard);
  };
  addEventListener("keydown", armEscape, true);
  onCleanup(() => {
    removeEventListener("keydown", armEscape, true);
    document.removeEventListener("keydown", escapeCard);
  });

  function draw(d: string, dashed: string, dots: string) {
    const [line, branch, dot] = wires.children as unknown as SVGPathElement[];
    if (drawn.d !== d) line.setAttribute("d", (drawn.d = d));
    if (drawn.dashed !== dashed) branch.setAttribute("d", (drawn.dashed = dashed));
    if (drawn.dots !== dots) dot.setAttribute("d", (drawn.dots = dots));
  }
  createEffect(on(() => shown().length, (n) => {
    cancelAnimationFrame(raf);
    if (n) raf = requestAnimationFrame(frame);
    else draw("", "", "");
  }));
  onCleanup(() => cancelAnimationFrame(raf));

  // A card that goes, by Close or because its thread was replaced, takes
  // what was kept about it.
  const forget = (id: string) => {
    if (ai().find(id)) return;
    for (const m of [cards, moved, anchors, placed, found, wordsOf, settled, full, heads, homes]) m.delete(id);
    moved.delete(awayKey(id));
  };

  // The thing under the pointer, skipping AI surfaces and lines.
  const pickAt = (x: number, y: number): Pointed | null => {
    const el = document.elementsFromPoint(x, y).find((e) => outsideAi(e) && !e.closest(".ai-wires"));
    return contextAt(el || null, props.route());
  };
  function flash(els: Element[]) {
    if (motionOff()) return;
    for (const el of els) el.classList.add("ai-drop");
    setTimeout(() => { for (const el of els) if (el !== dropEl) el.classList.remove("ai-drop"); }, FLASH_MS);
  }
  const mark = (el: Element | null) => {
    if (dropEl === el) return;
    dropEl?.classList.remove("ai-drop");
    dropEl = el;
    dropEl?.classList.add("ai-drop");
  };

  // Drag from a knob onto anything to start a thread about it. A press
  // that barely moves is a click, and Escape drops the drag.
  let endDrag: (() => void) | null = null;
  function startBranch(e: PointerEvent, parent?: string) {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    endDrag?.();
    const knob = e.currentTarget as HTMLElement;
    knob.setPointerCapture?.(e.pointerId);
    const from = knob.getBoundingClientRect();
    const x1 = from.left + from.width / 2, y1 = from.top + from.height / 2;
    const x0 = e.clientX, y0 = e.clientY;
    const move = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId || (!ghost && Math.hypot(ev.clientX - x0, ev.clientY - y0) < DRAG_START)) return;
      if (!ghost) { ghost = document.createElementNS("http://www.w3.org/2000/svg", "path"); ghost.setAttribute("class", "ghost"); wires.appendChild(ghost); }
      ghost.setAttribute("d", curve(x1, y1, ev.clientX, ev.clientY));
      mark(pickAt(ev.clientX, ev.clientY)?.el || null);
    };
    const end = () => {
      knob.removeEventListener("pointermove", move);
      knob.removeEventListener("pointerup", up);
      knob.removeEventListener("pointercancel", end);
      knob.removeEventListener("lostpointercapture", end);
      document.removeEventListener("keydown", escape, true);
      ghost?.remove();
      ghost = null;
      mark(null);
      endDrag = null;
    };
    const up = (ev: PointerEvent) => {
      if (ev.pointerId !== e.pointerId) return;
      const dragged = !!ghost;
      end();
      if (!dragged) return;
      const pointed = pickAt(ev.clientX, ev.clientY);
      if (pointed) open(pointed, parent, { x: ev.clientX + 16, y: ev.clientY - 24 });
    };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      end();
    };
    knob.addEventListener("pointermove", move);
    knob.addEventListener("pointerup", up);
    knob.addEventListener("pointercancel", end);
    knob.addEventListener("lostpointercapture", end);
    document.addEventListener("keydown", escape, true);
    endDrag = end;
  }
  onCleanup(() => endDrag?.());

  // Keyboard path to the same thing: a thread about what has focus.
  function branchHere(parent?: string) {
    const last = lastFocus && lastFocus.isConnected ? lastFocus : null;
    const pointed = contextAt(last, props.route());
    if (pointed) open(pointed, parent);
  }
  let lastFocus: Element | null = null;
  const remember = (e: FocusEvent) => { if (outsideAi(e.target as Element)) lastFocus = e.target as Element; };
  document.addEventListener("focusin", remember);
  onCleanup(() => document.removeEventListener("focusin", remember));

  function open(pointed: Pointed, parent?: string, at?: { x: number; y: number }, rest: Pointed[] = []) {
    const also = rest.length ? rest.flatMap((p) => (p.anchor ? [p.anchor] : [])) : undefined;
    const others = rest.length ? rest.map((p) => p.label) : undefined;
    const thread = props.store.ai.branch({ context: pointed.context, label: pointed.label, kind: pointed.kind, anchor: pointed.anchor, also, others, route: pointed.route, parent, spot: pointed.spot, place: pointed.anchor || !pointed.el ? undefined : placeOf(pointed.el), noteText: [pointed, ...rest].some((p) => p.noteText) });
    if (pointed.el) anchors.set(thread.id, pointed.el);
    if (pointed.words) wordsOf.set(thread.id, pointed.words);
    if (at) moved.set(thread.id, at);
    queueMicrotask(() => cards.get(thread.id)?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  // Ctrl+J and "Ask about this": one thread about every record given, its
  // card beside the first, with a line to each of the others.
  function point(targets: Pointed[], again = false) {
    const [first, ...rest] = targets;
    if (!first) return;
    // Pointed again at the record an empty card is about, Ctrl+J closes that
    // card, or goes to the words typed in it.
    const current = props.store.ai.thread;
    if (again && !rest.length && first.anchor && current.anchor === first.anchor && !hasContent({ ...current, label: "" })) {
      if (hasDraft(current.id)) cards.get(current.id)?.querySelector("textarea")?.focus();
      else props.store.ai.close(current.id);
      return;
    }
    const context = rest.reduce((c, p) => mergeContext(c, p.context), first.context);
    open({ ...first, context }, undefined, undefined, rest);
    flash(targets.flatMap((p) => (p.el ? [p.el] : [])));
  }

  // Closes a card. Words typed in it go to the pill, which then has the focus.
  function leave(id: string) {
    const words = draftOf(id)[0]().trim();
    props.store.ai.close(id);
    if (words && pill) addText(pill, words);
    return !!words;
  }
  function close(t: Thread) {
    // A changed title is saved as its field is left, not as the field goes.
    const at = document.activeElement;
    if (at instanceof HTMLElement && cards.get(t.id)?.contains(at)) at.blur();
    const empty = !t.runs.length && !t.busy && !t.queued.length;
    if (leave(t.id)) return;
    const back = askedFrom();
    if (empty && back) return back();
    // Where a page has a write box, that is its ask field. In a full screen
    // pane without one, the next Escape is the pane's, not the pill's.
    const [box] = uncovered(document.querySelectorAll(".today-tray[data-today]:not([hidden]) .composer textarea")) as HTMLElement[];
    const over = fullPane(), toggle = over?.querySelector<HTMLElement>(".full-toggle");
    (box ?? toggle ?? pill)?.focus();
    // E-ink can hide the tab strip, and that button with it.
    if (over && !box && document.activeElement !== toggle) focusScreen(over);
  }
  // Starts the card's conversation anew, about the same thing. A card about
  // nothing goes unless words are typed in it, and the pill starts the next one.
  function restart(t: Thread) {
    props.store.ai.restart(t.id);
    const card = cards.get(t.id);
    (card?.isConnected ? card.querySelector("textarea") : pill)?.focus();
  }
  // Opens a folded card where it is.
  function unfold(t: Thread) {
    setOpened(t.id);
    moved.delete(awayKey(t.id));
    props.store.ai.focus(t.id);
    layout();
  }
  // Folds an opened card from another screen again. The Fold button is gone
  // then, so focus goes to the one that opens the card.
  function fold(t: Thread) {
    setOpened("");
    layout();
    cards.get(t.id)?.querySelector<HTMLElement>(".ai-unfold")?.focus({ preventScroll: true });
  }

  function askFrom(text: string, field: Element, said: boolean) {
    const thread = props.store.ai.branch({ route: props.route(), anchor: ".head-search", hung: true });
    anchors.set(thread.id, field);
    void props.store.ai.ask(text, context(), thread.id, undefined, said);
    requestAnimationFrame(() => cards.get(thread.id)?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  props.register((prepared) => {
    if (pill && prepared) return addText(pill, prepared);
    // With a card open here the key goes on with it. Pressed again there, or
    // with text selected, it starts another conversation.
    const t = !outsideAi(document.activeElement) || context().selection ? undefined : openCard();
    if (!t || !reply(t.id)) pill?.focus();
  }, point, askFrom, closeOpen, reply);

  return (
    <>
      <svg class="ai-wires" aria-hidden="true" ref={wires}><path class="line" /><path class="branch" /><path class="dot" /></svg>
      <For each={shown()}>{(t) => <Card store={props.store} nav={props.nav} route={props.route} thread={t}
        ref={(el) => cards.set(t.id, el)}
        forget={() => forget(t.id)}
        view={() => views()[t.id]}
        away={() => strayId() === t.id}
        unfold={() => unfold(t)}
        fold={() => fold(t)}
        drag={(x, y) => { moved.delete(spotKey(t.id)); moved.set(spotKey(t.id), { x, y }); }}
        unpin={() => moved.delete(spotKey(t.id))}
        hold={() => {
          const was = [...moved];
          return () => { moved.clear(); for (const [key, at] of was) moved.set(key, at); };
        }}
        branch={(e) => startBranch(e, t.id)}
        branchHere={() => branchHere(t.id)}
        close={() => close(t)}
        leave={() => leave(t.id)}
        expand={() => props.onExpand(t.id)}
        restart={() => restart(t)} />}</For>
      <div class="ai-pill-ask ai-convo" data-ai-ui role="region" aria-label="Ask AI" ref={box} onClick={(e) => { if (!(e.target as Element).closest(".ai-knob")) pill?.focus(); }}
        onFocusIn={() => { setPillUsed(true); knobHintOnce(); lift(); }} onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setPillUsed(false); setKnobHint(false); requestAnimationFrame(lift); } }}>
        <TextSent id={pillSentId} shown={!!pillSealed()} class="ai-knob-hint" hint={knobHint() ? "Drag ⌖ onto anything to ask about it" : ""} />
        <AskField placeholder="Ask, or describe a change" busy={false} text={pillText} describedby={pillSentId} line={!!pillSealed()} send={ask} onEscape={() => { if (!closeOpen()) pill?.blur(); }} ref={(el) => (pill = el)}
          tools={<MessageSquare size={16} class="ai-mark" aria-hidden="true" />}
          end={<>
            <Show when={describe(context())}>{(what) => <span class="ai-with" title={`Sent with ${what()}`}>{what()}</span>}</Show>
            <button type="button" class="ai-knob" title="Drag onto anything to ask about it. Enter asks about what has focus." aria-label="Ask about something on the screen"
              onPointerDown={(e) => startBranch(e)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); branchHere(); } }}><Crosshair size={16} /></button>
          </>} />
      </div>
    </>
  );
}

function Card(props: { store: Store; nav: Navigate; route: () => string; thread: Thread; ref: (el: HTMLElement) => void; forget: () => void; view: () => View; away: () => boolean; unfold: () => void; fold: () => void; drag: (x: number, y: number) => void; unpin: () => void; hold: () => () => void; branch: (e: PointerEvent) => void; branchHere: () => void; close: () => void; leave: () => void; expand: () => void; restart: () => void }) {
  const store = useStore(props.store);
  const t = props.thread;
  let input!: HTMLTextAreaElement;
  let section!: HTMLElement;
  const [historyOpen, setHistoryOpen] = createSignal(false);
  // Whether this card can send a question now: focus is in it, it holds a
  // draft, or its latest message has buttons that send one.
  const [used, setUsed] = createSignal(false);
  const text = draftOf(t.id);
  const asks = () => used() || !!text[0]().trim() || store().ai.sendsScreen(t);
  const sentId = createUniqueId();
  const sealed = sealedNotes(props.store, () => asks() && !!screenContext(props.route()).selection);
  // Folded to its head on another screen, so it doesn't cover that screen's
  // controls, and on its own when there is no room for it.
  const folded = () => props.view() === "folded";
  onCleanup(props.forget);
  // Earlier messages show as edges stacked behind the card, newest nearest.
  const stacked = () => (store(), t.runs.slice(0, -1).reverse().slice(0, STACK_SHOWN));
  const send = (text: string, said: boolean) => props.store.ai.ask(text, screenContext(props.route()), t.id, undefined, said);
  const title = () => (store(), t.label || t.runs[0]?.prompt || "Ask AI");
  // Escape while the card is dragged puts it back where it was.
  let endGrab: (() => void) | undefined;
  onCleanup(() => endGrab?.());
  function grab(e: PointerEvent) {
    if (e.button !== 0 || folded() || (e.target as Element).closest("button")) return;
    const card = e.currentTarget as HTMLElement;
    const box = card.parentElement!.getBoundingClientRect();
    const dx = e.clientX - box.left, dy = e.clientY - box.top;
    endGrab?.();
    card.setPointerCapture?.(e.pointerId);
    const putBack = props.hold();
    const move = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) props.drag(ev.clientX - dx, ev.clientY - dy); };
    const up = (ev: Event) => { if ((ev as PointerEvent).pointerId === e.pointerId) endGrab?.(); };
    const escape = (ev: KeyboardEvent) => {
      if (ev.key !== "Escape") return;
      ev.preventDefault();
      ev.stopPropagation();
      endGrab?.();
      putBack();
    };
    endGrab = () => {
      endGrab = undefined;
      card.removeEventListener("pointermove", move);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) card.removeEventListener(type, up);
      document.removeEventListener("keydown", escape, true);
    };
    document.addEventListener("keydown", escape, true);
    card.addEventListener("pointermove", move);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) card.addEventListener(type, up);
  }
  // Escape in a field with text in it only leaves the field; the next one,
  // or one in an empty field, closes the card.
  const escape = () => { if (input.value.trim()) section.focus(); else props.close(); };
  return (
    <section class="ai-card ai-convo" data-ai-ui data-folded={folded() || undefined} hidden={props.view() === "hidden"} aria-label={`AI: ${title()}`} tabIndex={-1} ref={(el) => { section = el; props.ref(el); keepFocus(el, () => input.focus({ preventScroll: true })); }}
      onFocusIn={() => { setUsed(true); if (!folded()) props.store.ai.focus(t.id); }}
      onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setUsed(false); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); props.close(); } }}>
      <Show when={stacked().length && !historyOpen()}>
        <div class="ai-card-stack">
          <For each={stacked()}>{(run, i) => (
            <button type="button" class="layer" style={{ "--i": i() }} title={run.prompt} aria-label={`Show earlier messages: ${run.prompt}`} onClick={() => setHistoryOpen(true)}>{run.prompt}</button>
          )}</For>
        </div>
      </Show>
      <header class="ai-card-head" onPointerDown={grab} onDblClick={() => { if (!folded()) props.unpin(); }}
        onClick={(e) => { if (folded() && !(e.target as Element).closest("button, .ai-others")) props.unfold(); }}
        title={folded() ? undefined : "Drag to move. Double-click to put it back beside what it is about."}>
        {/* Only what the card is about; its prompts already show below and behind it. */}
        <AnswerHead title={(store(), t.kind && t.label ? `${t.kind} ${t.label}` : t.label || (folded() ? title() : ""))} waits={(store(), t.busy || t.queued.length > 0)}
          onOpen={(store(), t.runs.length) ? props.expand : undefined} onNew={(store(), t.runs.length) && !folded() ? props.restart : undefined} onClose={props.close} closeTitle="Close (Esc)">
          {/* The app has no tooltip component; this one shows on hover and on keyboard focus. */}
          <Show when={t.others?.length ? t.others : undefined}>{(others) => (
            <span class="ai-others" tabIndex={0} data-tip={others().join("\n")} aria-label={`${others().length} more: ${others().join(", ")}`}>+{others().length} more</span>
          )}</Show>
          <Show when={props.away() && t.route}>{(route) => {
            const name = () => (route().startsWith("page/") ? "Open note" : `Open ${screenName(store(), { route: route() })}`);
            return <Button variant="link" tone="quiet" class="away" title={name()} onClick={() => props.nav.go(route())}><span>{name()}</span></Button>;
          }}</Show>
          <Show when={folded()} fallback={<Show when={props.away()}><IconButton size="sm" label="Fold" onClick={props.fold}><ChevronDown size={12} /></IconButton></Show>}>
            <IconButton class="ai-unfold" size="sm" label="Show the conversation" onClick={props.unfold}><ChevronUp size={12} /></IconButton>
          </Show>
        </AnswerHead>
      </header>
      <Sealed store={props.store} thread={t} />
      <div class="ai-card-body">
        <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={t} said={!!sealed()} send={(text) => void send(text, !!sealed())} leave={props.leave} history={[historyOpen, setHistoryOpen]} narrow />
      </div>
      <TextSent id={sentId} shown={!!sealed()} />
      <AskField placeholder={(store(), t.runs.length) ? "Reply" : t.label ? "Ask about this" : "Ask, or describe a change"} text={text} describedby={sentId} line={!!sealed()} busy={(store(), t.busy)} send={send} onEscape={escape} ref={(el) => (input = el)} label="Reply" />
      <button type="button" class="ai-knob" title="Drag onto anything to ask about it in a new thread" aria-label="New thread about something on the screen"
        onPointerDown={props.branch} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); props.branchHere(); } }}><Crosshair size={16} /></button>
    </section>
  );
}
