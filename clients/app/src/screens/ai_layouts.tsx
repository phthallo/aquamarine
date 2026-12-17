import { createEffect, createResource, createSignal, For, on, onCleanup, Show, type Accessor, type JSX } from "solid-js";
import { ChevronUp, Crosshair, Maximize2, MessageSquare, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { Composer } from "~/ui/composer";
import { IconButton } from "~/ui/icon-button";
import { cn } from "~/lib/utils";
import type { Store } from "../store";
import type { AiContext, AiRun } from "../types";
import type { Nav } from "./shell";
import type { Thread } from "../ai_session";
import { motionOff } from "../eink";
import { groupLabel, hasContent, mergeContext, pastOfAll, sameRoute } from "../ai_session";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import { AI_PLACED, Answer, AnswerAnnouncer, ContextChips, describe, QueuedList, RunError, useContextParts } from "./ai_bar";
import { collectContext, REF_KEYS } from "../ai_refs";
import { BulkStatus, ProposalBar } from "./ai_inline";
import { attrIs, contextAt, type Pointed } from "../point_context";
import { keysFor } from "../collection_keys";
import { aiHost, captureAiAgreed, labelSealed, notesSealed } from "../suggest_setting";
import { CaptureConsent } from "./capture_consent";

type Navigate = Pick<Nav, "go" | "task" | "page">;
// `point`, from the layouts that can, opens a thread beside the records given.
export type Register = (focus: () => void, point?: (targets: Pointed[]) => void) => void;
interface Common { store: Store; nav: Navigate; route: () => string; register?: Register }

// Every AI surface carries `data-ai-ui`: the shell keeps its shortcuts out
// of them, and dropping a new thread never lands on one.
const outsideAi = (el: Element | null) => !!el && !el.closest("[data-ai-ui]");

// What is selected on the screen, as it changes. Focus or a selection inside
// an AI surface keeps what was there before, so clicking a card's buttons
// does not count the card's own rows as the selection.
function useScreenContext(route: () => string): Accessor<AiContext> {
  const [context, setContext] = createSignal<AiContext>(collectContext(route(), true));
  const track = () => {
    if (!outsideAi(document.activeElement) && document.activeElement !== document.body) return;
    const anchor = document.getSelection()?.anchorNode;
    if (anchor && !outsideAi(anchor instanceof Element ? anchor : anchor.parentElement)) return;
    setContext(collectContext(route(), true));
  };
  document.addEventListener("selectionchange", track);
  document.addEventListener("focusin", track);
  createEffect(on(route, track, { defer: true }));
  onCleanup(() => {
    document.removeEventListener("selectionchange", track);
    document.removeEventListener("focusin", track);
  });
  return context;
}

// One line to type in. Enter sends once, clearing the field straight away;
// a send that fails puts the text back if nothing new was typed. While the
// thread is busy a send is queued. Escape is the caller's; when it leaves
// focus nowhere, focus goes back to where it was before the field, such as
// the control Ctrl+J was pressed on.
function AskField(props: { placeholder: string; busy: boolean; send: (text: string) => Promise<boolean>; onEscape?: () => void; ref?: (el: HTMLTextAreaElement) => void; label?: string; tools?: JSX.Element; end?: JSX.Element; class?: string }) {
  let opener: HTMLElement | null = null;
  const escape = () => {
    props.onEscape?.();
    const at = document.activeElement;
    if ((!at || at === document.body) && opener?.isConnected) opener.focus();
  };
  const field = (el: HTMLTextAreaElement) => {
    el.addEventListener("focus", (e) => {
      const from = e.relatedTarget;
      if (from instanceof HTMLElement && !el.closest("[data-ai-ui]")?.contains(from)) opener = from;
    });
    props.ref?.(el);
  };
  return (
    <Composer class={cn("ai-ask", props.class)} placeholder={props.placeholder} label={props.label || "Ask AI"} busy={props.busy}
      onSend={(text) => props.send(text.trim())} onEscape={props.onEscape && escape} ref={field} tools={props.tools} end={props.end} />
  );
}

// A thread's latest message and answer. Earlier ones fold into "2 earlier"
// and open above it.
export function ThreadBody(props: { store: Store; nav: Navigate; route: () => string; thread: Thread; send: (text: string) => void; other: () => void; history?: [Accessor<boolean>, (open: boolean) => void]; narrow?: boolean }) {
  const store = useStore(props.store);
  const runs = () => (store(), props.thread.runs);
  const busy = () => (store(), props.thread.busy);
  const earlier = () => runs().slice(0, -1);
  const [open, setOpen] = props.history || createSignal(false);
  return (
    <>
      {/* With a card's stacked tabs opening them, only Hide shows here. */}
      <Show when={earlier().length && (!props.history || open())}>
        <button type="button" class="ai-earlier" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
          {open() ? "Hide earlier" : `${earlier().length} earlier`}
        </button>
        <Show when={open()}>
          <div class="ai-history">
            <For each={earlier()}>{(run) => (
              <div class="ai-run">
                <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
                <Answer store={props.store} nav={props.nav} route={props.route} run={run} latest={false} send={props.send} other={props.other} brief narrow={!!props.narrow} />
              </div>
            )}</For>
          </div>
        </Show>
      </Show>
      <Show when={runs().at(-1)}>{(run) => (
        <div class="ai-run">
          <p class="ai-prompt" title={run().prompt}>{run().prompt}</p>
          <Answer store={props.store} nav={props.nav} route={props.route} run={run()} latest={run().status === "done" && !busy()} send={props.send} other={props.other} brief narrow={!!props.narrow} />
          <RunError run={run()} retry={busy() ? undefined : () => void props.store.ai.retry(run(), collectContext(props.route(), false), props.thread.id)} />
        </div>
      )}</Show>
      <AnswerAnnouncer run={() => runs().at(-1)} />
      <Show when={busy()}>
        <p class="ai-busy" role="status">Working… <Button variant="ghost" size="sm" class="ai-stop" onClick={() => props.store.ai.cancel(props.thread.id)}>Stop</Button></p>
      </Show>
      <QueuedList store={props.store} thread={props.thread} />
      <Show when={(store(), props.thread.error)}>{(error) => <p class="ai-error" role="alert">{error()}</p>}</Show>
    </>
  );
}

// Whether a finished run has anything to read beyond its proposed changes,
// which show where they land.
function hasReading(run: AiRun) {
  if (run.status === "failed" || run.question) return true;
  if (run.actions.some((a) => a.remote && a.status === "proposed")) return true;
  const blocks = run.blocks?.length ? run.blocks : run.reply ? [{ type: "text" as const, text: run.reply }] : [];
  return blocks.some((b) => b.type === "question" || b.type === "records" || (b.type === "text" && !!b.text.trim() && !run.actions.length));
}

// ---------------------------------------------------------------------------
// Beside changes: a small ask pill; each thread is a card placed next to
// what it changed or was asked about, with lines to each of those. Cards
// follow their targets until dragged. Dragging the + of a card or the pill
// onto anything on any screen starts a thread about that thing.

const CARD_GAP = 28;
const EDGE = 12;
const MAX_WIRES = 8;
// How far the pointer moves before a press on a knob counts as a drag.
const DRAG_START = 5;
const KNOB_HINT_KEY = "aquamarine.ai-knob-hint-shown";
const NUDGE = 24;
const FLASH_MS = 300;
// The `data-ref` kind of the records each tool family changes.
const RECORD_KIND: Record<string, string> = { tasks: "task", events: "event", notes: "page" };

type Box = { x: number; y: number; w: number; h: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function AnchoredAi(props: Common & { onExpand: (thread: string) => void; chatOpen: boolean }) {
  const store = useStore(props.store);
  const ai = () => store().ai;
  const context = useScreenContext(props.route);
  const cards = new Map<string, HTMLElement>();
  const moved = new Map<string, { x: number; y: number }>();
  const anchors = new Map<string, Element>();
  // Where each card was last put, and what it was last pointed at.
  const placed = new Map<string, { x: number; y: number }>();
  const found = new Map<string, { key: string; els: Element[] }>();
  const shown = () => ai().threads.filter(hasContent);
  let pill: HTMLTextAreaElement | undefined;
  let wires!: SVGSVGElement;
  let ghost: SVGPathElement | null = null;
  let dropEl: Element | null = null;

  props.register?.(() => pill?.focus(), point);

  // The open field sits bottom right. It moves up off any bar under it, such
  // as Today's write box (whose width it then takes) or a canvas's zoom
  // control and pen tools; those carry data-bottom-chrome.
  let box: HTMLDivElement | undefined;
  const lift = () => {
    if (!box) return;
    for (const p of PILL_PLACE) box.style.removeProperty(p);
    if (!box.matches(":focus-within, :has(textarea:not(:placeholder-shown))")) return;
    const r = box.getBoundingClientRect();
    let top = Infinity;
    let right = -Infinity;
    let composer: DOMRect | undefined;
    for (const bar of document.querySelectorAll<HTMLElement>("[data-bottom-chrome], .today-tray")) {
      // Today's tray is a whole column on wide screens; only its box is low.
      const own = bar.querySelector(".composer")?.getBoundingClientRect();
      const b = own ?? bar.getBoundingClientRect();
      if (!b.width || b.right <= r.left || b.left >= r.right || b.bottom <= r.top || b.top >= innerHeight) continue;
      top = Math.min(top, b.top);
      right = Math.max(right, b.right);
      composer ??= own;
    }
    if (top === Infinity) return;
    // Lined up with the box or bar it sits on.
    box.style.setProperty("--ai-pill-bottom", `${Math.round(innerHeight - top + 8)}px`);
    box.style.setProperty("--ai-pill-right", `${Math.round(innerWidth - (composer?.right ?? right))}px`);
    if (composer) box.style.setProperty("--ai-pill-width", `${Math.round(composer.width)}px`);
  };
  addEventListener("resize", lift);
  onCleanup(() => removeEventListener("resize", lift));

  // The knob's job is said once per device, the first time the pill gets focus.
  const [knobHint, setKnobHint] = createSignal(false);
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
  // first record selected, if any.
  async function ask(text: string) {
    const now = context();
    const kind = Object.keys(REF_KEYS).find((k) => now[REF_KEYS[k]]?.length);
    const ref = kind ? `${kind}:${now[REF_KEYS[kind]]![0]}` : null;
    const thread = props.store.ai.branch({ anchor: ref ? attrIs("data-ref", ref) : undefined, route: props.route() });
    return props.store.ai.ask(text, now, thread.id);
  }

  // Elements are looked up again only after the store changes or one of
  // them leaves the page, not every frame.
  let version = 0;
  createEffect(on(store, () => version++));
  const targetsOf = (t: Thread): Element[] => {
    const held = anchors.get(t.id);
    const key = `${version}|${t.anchor || ""}|${t.runs.map((r) => r.id).join(",")}`;
    const cached = found.get(t.id);
    if (cached && cached.key === key && (!held || held.isConnected) && cached.els.every((e) => e.isConnected)) return held?.isConnected ? [held, ...cached.els.filter((e) => e !== held)] : cached.els;
    const content = document.querySelector(".content") || document.body;
    // A record's row in the sidebar is never a target: a card there sits
    // far from the change, so without one in the page it waits by the pill.
    const onPage = (selector: string) => [...document.querySelectorAll(selector)].find((e) => outsideAi(e) && !e.closest(".side"));
    const out: Element[] = [];
    if (held?.isConnected) out.push(held);
    else if (t.anchor) {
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
      const el = content.querySelector(attrIs("data-ai-action", a.id))
        || (a.status === "applied" && kind && typeof id === "string" ? content.querySelector(attrIs("data-ref", `${kind}:${id}`)) : null);
      if (el && outsideAi(el) && !out.includes(el)) out.push(el);
    }
    found.set(t.id, { key, els: out.filter((e) => e !== held) });
    return out;
  };

  // Beside the targets, never over the sidebar, whose right edge is `minX`.
  function place(rects: DOMRect[], w: number, vw: number, minX: number) {
    const u = rects.reduce((a, r) => ({ left: Math.min(a.left, r.left), top: Math.min(a.top, r.top), right: Math.max(a.right, r.right), bottom: Math.max(a.bottom, r.bottom) }), { left: Infinity, top: Infinity, right: -Infinity, bottom: -Infinity });
    let x = u.right + CARD_GAP, y = u.top - 8;
    if (x + w > vw - EDGE) x = u.left - CARD_GAP - w;
    if (x < minX) { x = Math.max(u.left, minX); y = u.bottom + CARD_GAP / 2; }
    return { x, y };
  }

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
  function layout() {
    const vw = window.innerWidth, vh = window.innerHeight;
    const threads = shown();
    const measured = threads.flatMap((t) => {
      const el = cards.get(t.id);
      if (!el) return [];
      const targets = targetsOf(t);
      const rects = targets.map((e) => e.getBoundingClientRect()).filter((r) => r.width && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw);
      const stack = el.querySelector<HTMLElement>(".ai-card-stack")?.offsetHeight || 0;
      return [{ t, el, targets, rects, w: el.offsetWidth, h: el.offsetHeight, stack }];
    });

    // Cards with nothing to point at yet stack upward from the pill.
    const bar = pill?.isConnected ? pill.closest(".ai-pill-ask")?.getBoundingClientRect() : undefined;
    const side = document.querySelector(".side")?.getBoundingClientRect();
    const minX = side && side.width && side.right > 0 && side.right < vw / 2 ? side.right + EDGE : EDGE;
    let stackTop = bar ? bar.top - CARD_GAP / 2 : 0;

    let d = "", dashed = "", dots = "";
    let free = 0;
    const boxes: Box[] = [];
    const byId = new Map<string, Box>();
    for (const m of measured) {
      const { t, w, h, rects } = m;
      const pin = moved.get(t.id);
      // A card whose targets scrolled away waits by the pill, where its link
      // leads back to them; one whose targets went stays where it was.
      let pos = pin || (rects.length ? place(rects, w, vw, minX) : m.targets.length ? undefined : placed.get(t.id));
      if (!pos && bar) {
        // The pill sits in the corner, so the card is kept on screen.
        pos = { x: Math.max(16, Math.min(bar.left + bar.width / 2 - w / 2, vw - w - 16)), y: stackTop - h };
        stackTop = pos.y - m.stack - CARD_GAP / 2;
      }
      if (!pos) { pos = { x: vw - w - 24 - free * 18, y: vh - h - 96 - free * 18 }; free++; }
      const top = EDGE + m.stack, bottom = vh - h - 64;
      let x = Math.round(Math.min(Math.max(pos.x, pin ? EDGE : minX), vw - w - EDGE));
      let y = Math.round(Math.min(Math.max(pos.y, top), bottom));
      // Two cards about the same thing step down rather than cover each other.
      if (!pin) for (let n = 0; n < 20 && boxes.some((b) => overlaps(b, { x, y: y - m.stack, w, h: h + m.stack })); n++) {
        y += NUDGE;
        if (y > bottom) { y = top; x = Math.max(EDGE, x - NUDGE); }
      }
      if (!pin && rects.length) placed.set(t.id, { x, y });
      const box = { x, y: y - m.stack, w, h: h + m.stack };
      boxes.push(box);
      byId.set(t.id, { x, y, w, h });
      const transform = `translate(${x}px, ${y}px)`;
      if (m.el.style.transform !== transform) m.el.style.transform = transform;
      const away = !m.targets.length && !!t.route && !sameRoute(props.store, t.route, props.route()) && !!(t.anchor || anchors.has(t.id));
      if (m.el.hasAttribute("data-away") !== away) m.el.toggleAttribute("data-away", away);
      for (const r of rects) {
        const right = r.left + r.width / 2 > x + w / 2;
        const x1 = right ? x + w : x, y1 = y + 18;
        const x2 = right ? r.left : r.right, y2 = r.top + Math.min(r.height / 2, 12);
        d += curve(x1, y1, x2, y2);
        dots += `M${x2 - 2.5},${y2}a2.5,2.5 0 1,0 5,0a2.5,2.5 0 1,0 -5,0`;
      }
    }
    for (const t of threads) {
      const child = byId.get(t.id), parent = t.parent ? byId.get(t.parent) : undefined;
      if (child && parent) dashed += curve(parent.x + parent.w, parent.y + parent.h / 2, child.x, child.y + 18);
    }
    draw(d, dashed, dots);
  }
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
    for (const m of [cards, moved, anchors, placed, found]) m.delete(id);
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
    const thread = props.store.ai.branch({ context: pointed.context, label: pointed.label, kind: pointed.kind, anchor: pointed.anchor, also, others, route: pointed.route, parent, spot: pointed.spot, noteText: [pointed, ...rest].some((p) => p.noteText) });
    if (pointed.el) anchors.set(thread.id, pointed.el);
    if (at) moved.set(thread.id, at);
    queueMicrotask(() => cards.get(thread.id)?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  // Ctrl+J and "Ask about this": one thread about every record given, its
  // card beside the first, with a line to each of the others.
  function point(targets: Pointed[]) {
    const [first, ...rest] = targets;
    if (!first) return;
    const context = rest.reduce((c, p) => mergeContext(c, p.context), first.context);
    open({ ...first, context }, undefined, undefined, rest);
    flash(targets.flatMap((p) => (p.el ? [p.el] : [])));
  }

  function close(t: Thread) {
    props.store.ai.close(t.id);
    pill?.focus();
  }

  return (
    <>
      <svg class="ai-wires" aria-hidden="true" ref={wires}><path class="line" /><path class="branch" /><path class="dot" /></svg>
      <For each={shown()}>{(t) => <Card store={props.store} nav={props.nav} route={props.route} thread={t}
        ref={(el) => cards.set(t.id, el)}
        forget={() => forget(t.id)}
        drag={(x, y) => moved.set(t.id, { x, y })}
        unpin={() => moved.delete(t.id)}
        branch={(e) => startBranch(e, t.id)}
        branchHere={() => branchHere(t.id)}
        close={() => close(t)}
        expand={() => { props.store.ai.focus(t.id); props.onExpand(t.id); }} />}</For>
      {/* The chat opened in full has its own field where the pill would sit. */}
      <Show when={!props.chatOpen}>
        <div class="ai-pill-ask ai-convo" data-ai-ui role="region" aria-label="Ask AI" ref={box} onClick={(e) => { if (!(e.target as Element).closest(".ai-knob")) pill?.focus(); }}
          onFocusIn={() => { knobHintOnce(); lift(); }} onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) { setKnobHint(false); requestAnimationFrame(lift); } }}>
          <Show when={knobHint()}><p class="ai-knob-hint" role="status">Drag ⌖ onto anything to ask about it</p></Show>
          <AskField placeholder="Ask, or describe a change" busy={false} send={ask} onEscape={() => pill?.blur()} ref={(el) => (pill = el)}
            tools={<MessageSquare size={16} class="ai-mark" aria-hidden="true" />}
            end={<>
              <Show when={describe(context())}>{(what) => <span class="ai-with" title={`Sent with ${what()}`}>{what()}</span>}</Show>
              <button type="button" class="ai-knob" title="Drag onto anything to ask about it. Enter asks about what has focus." aria-label="Ask about something on the screen"
                onPointerDown={(e) => startBranch(e)} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); branchHere(); } }}><Crosshair size={14} /></button>
            </>} />
        </div>
      </Show>
    </>
  );
}

const STACK_SHOWN = 2;
const PILL_PLACE = ["--ai-pill-bottom", "--ai-pill-right", "--ai-pill-width"];

function Card(props: { store: Store; nav: Navigate; route: () => string; thread: Thread; ref: (el: HTMLElement) => void; forget: () => void; drag: (x: number, y: number) => void; unpin: () => void; branch: (e: PointerEvent) => void; branchHere: () => void; close: () => void; expand: () => void }) {
  const store = useStore(props.store);
  const t = props.thread;
  let input!: HTMLTextAreaElement;
  let section!: HTMLElement;
  const [historyOpen, setHistoryOpen] = createSignal(false);
  // Folded to its head while another screen is open, so it doesn't cover
  // that screen's controls. It opens again back on its own screen, or when
  // it takes focus.
  const home = t.route || props.route();
  const [opened, setOpened] = signalPer(props.route, false);
  const folded = () => !sameRoute(props.store, props.route(), home) && !opened();
  onCleanup(props.forget);
  // Earlier messages show as edges stacked behind the card, newest nearest.
  const stacked = () => (store(), t.runs.slice(0, -1).reverse().slice(0, STACK_SHOWN));
  const send = (text: string) => props.store.ai.ask(text, collectContext(props.route(), false), t.id);
  const title = () => (store(), t.label || t.runs[0]?.prompt || "Ask AI");
  function grab(e: PointerEvent) {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    const card = e.currentTarget as HTMLElement;
    const box = card.parentElement!.getBoundingClientRect();
    const dx = e.clientX - box.left, dy = e.clientY - box.top;
    card.setPointerCapture?.(e.pointerId);
    const move = (ev: PointerEvent) => { if (ev.pointerId === e.pointerId) props.drag(ev.clientX - dx, ev.clientY - dy); };
    const up = (ev: Event) => {
      if ((ev as PointerEvent).pointerId !== e.pointerId) return;
      card.removeEventListener("pointermove", move);
      for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) card.removeEventListener(type, up);
    };
    card.addEventListener("pointermove", move);
    for (const type of ["pointerup", "pointercancel", "lostpointercapture"]) card.addEventListener(type, up);
  }
  // Escape in a field with text in it only leaves the field; the next one,
  // or one in an empty field, closes the card.
  const escape = () => { if (input.value.trim()) section.focus(); else props.close(); };
  // A card about records in encrypted collections sends their labels only
  // under the capture opt-in, and one about text read from an encrypted
  // note (a canvas's cards) that text.
  const [sealed] = createResource(() => {
    const text = !!(t.noteText && t.context?.selection);
    return (t.context?.labels || text) && ([t.context?.labels, text] as const);
  }, async ([labels, text]) => {
    try { await keysFor(props.store).ready(); } catch { return null; }
    if (text && (await notesSealed(props.store))) return { ...(await aiHost(props.store)), text: true };
    return labels && Object.keys(labels).some((ref) => labelSealed(props.store, ref)) ? { ...(await aiHost(props.store)), text: false } : null;
  });
  const unsent = () => { store(); const host = sealed(); return host && !(host.endpoint && captureAiAgreed(props.store, host.endpoint)) ? host : null; };
  const [asking, setAsking] = createSignal(false);
  return (
    <section class="ai-card ai-convo" data-ai-ui data-folded={folded() || undefined} aria-label={`AI: ${title()}`} tabIndex={-1} ref={(el) => { section = el; props.ref(el); }}
      onFocusIn={() => { setOpened(true); props.store.ai.focus(t.id); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); props.close(); } }}>
      <Show when={stacked().length && !historyOpen()}>
        <div class="ai-card-stack">
          <For each={stacked()}>{(run, i) => (
            <button type="button" class="layer" style={{ "--i": i() }} title={run.prompt} aria-label={`Show earlier messages: ${run.prompt}`} onClick={() => setHistoryOpen(true)}>{run.prompt}</button>
          )}</For>
        </div>
      </Show>
      <header class="ai-card-head" onPointerDown={grab} onDblClick={props.unpin} title="Drag to move. Double-click to put it back beside what it is about.">
        {/* Only what the card is about; its prompts already show below and behind it. */}
        <span class="ctx">{(store(), t.kind && t.label ? `${t.kind} · ${t.label}` : t.label || (folded() ? title() : ""))}</span>
        <Show when={folded()}>
          <IconButton class="x" label="Show the conversation" onClick={() => setOpened(true)}><ChevronUp size={14} /></IconButton>
        </Show>
        {/* The app has no tooltip component; this one shows on hover and on keyboard focus. */}
        <Show when={t.others?.length ? t.others : undefined}>{(others) => (
          <span class="ai-others" tabIndex={0} data-tip={others().join("\n")} aria-label={`${others().length} more: ${others().join(", ")}`}>+{others().length} more</span>
        )}</Show>
        <Show when={t.route}>{(route) => <button type="button" class="link ai-link away" data-tone="quiet" onClick={() => props.nav.go(route())}>Show</button>}</Show>
        <Show when={(store(), t.runs.length)}>
          <IconButton class="x" label="Open in the chat" onClick={props.expand}><Maximize2 size={14} /></IconButton>
        </Show>
        <IconButton class="x" label="Close" title="Close (Esc)" onClick={props.close}><X size={14} /></IconButton>
      </header>
      <Show when={unsent()}>{(host) => (
        <p class="ai-sealed">
          {host().text ? "Encrypted. The text isn't sent." : Object.keys(t.context?.labels || {}).length > 1 ? "Encrypted. Only their ids are sent." : "Encrypted. Only its id is sent."}
          <Show when={host().endpoint}>{(endpoint) => (
            <button type="button" class="link ai-link" data-tone="quiet" onClick={() => { setAsking(true); props.store.captureChat.askAi(endpoint()); }}>{host().text ? "Send text too" : "Send name too"}</button>
          )}</Show>
        </p>
      )}</Show>
      {/* A click on Allow or Not now ends this card's ask. */}
      <Show when={asking() && unsent()}><div class="ai-consent" onClick={() => setAsking(false)}><CaptureConsent store={props.store} /></div></Show>
      <div class="ai-card-body">
        <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={t} send={(text) => void send(text)} other={() => input.focus()} history={[historyOpen, setHistoryOpen]} narrow />
      </div>
      <AskField placeholder={(store(), t.runs.length) ? "Reply" : `Ask about ${title()}`} busy={(store(), t.busy)} send={send} onEscape={escape} ref={(el) => (input = el)} label="Reply" />
      <button type="button" class="ai-knob" title="Drag onto anything to ask about it in a new thread" aria-label="New thread about something on the screen"
        onPointerDown={props.branch} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); props.branchHere(); } }}><Crosshair size={14} /></button>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Command box: Ctrl+J opens a box over the screen. A run that only proposes
// changes closes it and leaves a short notice; anything to read keeps it open.

export function CommandAi(props: Common & { open: boolean; onOpen: () => void; onClose: () => void }) {
  const store = useStore(props.store);
  const ai = () => store().ai;
  const context = useScreenContext(props.route);
  const [receipt, setReceipt] = createSignal<AiRun | null>(null);
  let input: HTMLTextAreaElement | undefined;
  props.register?.(() => input?.focus());

  const parts = useContextParts();
  const send = async (text: string) => {
    const sent = await props.store.ai.ask(text, context(), undefined, parts.off());
    if (sent) parts.reset();
    return sent;
  };
  const last = () => ai().runs.at(-1);

  // Focus goes back where it was when the box closes, or to the notice
  // left in its place.
  let before: Element | null = null;
  let toReceipt = false;
  createEffect(on(() => props.open, (open) => {
    if (open) { before = document.activeElement; return; }
    const receiptNext = toReceipt;
    toReceipt = false;
    queueMicrotask(() => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const target = receiptNext ? document.querySelector<HTMLElement>(".ai-receipt button") : before instanceof HTMLElement && before.isConnected ? before : null;
      target?.focus();
    });
  }, { defer: true }));

  createEffect(on(() => [last()?.id, last()?.status] as const, ([, status], prior) => {
    const run = last();
    if (!run || status === "running" || !prior || prior[1] !== "running") return;
    if (props.open && hasReading(run)) return;
    setReceipt(run);
    toReceipt = props.open;
    props.onClose();
  }));

  // A click outside the box closes it.
  const outside = (e: PointerEvent) => { if (props.open && outsideAi(e.target as Element)) props.onClose(); };
  document.addEventListener("pointerdown", outside, true);
  onCleanup(() => document.removeEventListener("pointerdown", outside, true));

  return (
    <>
      <Show when={props.open}>
        {/* Dims the page, which the box covers the top of. */}
        <div class="ai-command-scrim" aria-hidden="true" />
        {/* An answer placed on the canvas would sit under the box. */}
        <section class="ai-command ai-convo" data-ai-ui role="dialog" aria-label="Ask AI" ref={(el) => el.addEventListener(AI_PLACED, () => props.onClose())} onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); props.onClose(); } }}>
          <AskField placeholder={ai().runs.length ? "Reply" : ai().thread.label ? `Ask about ${ai().thread.label}` : "Ask, or describe a change"} busy={ai().busy} send={send} onEscape={props.onClose} ref={(el) => { input = el; queueMicrotask(() => el.focus()); }} />
          <Show when={ai().runs.length || ai().busy || ai().error}>
            <div class="ai-command-body">
              <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={ai().thread} send={(text) => void send(text)} other={() => input?.focus()} />
            </div>
          </Show>
          <div class="ai-context">
            {/* A thread started from a record's menu sends that record too. */}
            <ContextChips store={props.store} context={mergeContext(ai().thread.context, context())} off={parts.off()} toggle={parts.toggle} />
            <Show when={ai().runs.length && !ai().busy}><button type="button" class="link ai-link" data-tone="quiet" onClick={() => { props.store.ai.restart(); input?.focus(); }}>New conversation</button></Show>
          </div>
        </section>
      </Show>
      <Show when={!props.open && receipt()} keyed>{(run) => <Receipt store={props.store} run={run} show={() => { setReceipt(null); props.onOpen(); }} dismiss={() => setReceipt(null)} retry={() => { setReceipt(null); void props.store.ai.retry(run, context(), undefined, parts.off()).then((sent) => sent && parts.reset()); }} />}</Show>
    </>
  );
}

// A finished run in one line: its changes and what became of them, or the
// start of its reply. It goes after a while, but not while the pointer or
// focus is on it, and the wait starts over after each use.
const RECEIPT_MS = 12000;
function Receipt(props: { store: Store; run: AiRun; show: () => void; dismiss: () => void; retry: () => void }) {
  const store = useStore(props.store);
  let timer = 0;
  let held = 0;
  const wait = () => { clearTimeout(timer); if (!held) timer = window.setTimeout(props.dismiss, RECEIPT_MS); };
  const hold = () => { held++; clearTimeout(timer); };
  const release = () => { held = Math.max(0, held - 1); wait(); };
  wait();
  onCleanup(() => clearTimeout(timer));
  const actions = () => props.run.actions.filter((a) => !a.remote).map((a) => store().ai.latest(a));
  const proposed = () => actions().filter((a) => a.status === "proposed");
  const applied = () => actions().filter((a) => a.status === "applied");
  const key = () => `${props.run.id}:workspace`;
  const text = () => {
    if (props.run.status === "failed") return props.run.error || "The AI didn't answer.";
    if (proposed().length) return groupLabel(proposed());
    if (applied().length) return `${applied().length} ${pastOfAll(applied())}`;
    return (props.run.reply || "Answered").split("\n")[0].slice(0, 90);
  };
  return (
    <div class="ai-receipt" data-ai-ui role="status" onPointerEnter={hold} onPointerLeave={release} onFocusIn={hold} onFocusOut={release} onClick={wait}>
      <span class="t">{text()}</span>
      <BulkStatus store={props.store} bulkKey={key()} />
      <Show when={props.run.status === "failed"}>
        <Button variant="ghost" size="sm" onClick={props.retry}>Try again</Button>
      </Show>
      <Show when={proposed().length}>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={() => props.store.ai.bulk(key(), proposed(), "apply")}>Accept all</button>
      </Show>
      <Show when={!proposed().length && applied().some((a) => a.undoable)}>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={() => props.store.ai.bulk(key(), applied().filter((a) => a.undoable), "undo")}>Undo</button>
      </Show>
      <button type="button" class="link ai-link" data-tone="quiet" onClick={props.show}>Show</button>
      <IconButton label="Dismiss" onClick={props.dismiss}><X size={14} /></IconButton>
    </div>
  );
}

// ---------------------------------------------------------------------------
// In place: one line in the status bar to ask, with Accept all for every
// change waiting on the screens. The answer opens above it only when it has
// something to read.

export function InPlaceAi(props: Common) {
  const store = useStore(props.store);
  const ai = () => store().ai;
  const context = useScreenContext(props.route);
  const [open, setOpen] = createSignal(false);
  let input: HTMLTextAreaElement | undefined;
  let root!: HTMLDivElement;
  props.register?.(() => input?.focus());

  const send = (text: string) => props.store.ai.ask(text, context());
  const last = () => ai().runs.at(-1);
  createEffect(on(() => [last()?.id, last()?.status] as const, ([, status], before) => {
    const run = last();
    if (run && status !== "running" && before?.[1] === "running") setOpen(hasReading(run));
  }, { defer: true }));

  const outside = (e: PointerEvent) => { if (open() && !root.contains(e.target as Node)) setOpen(false); };
  document.addEventListener("pointerdown", outside, true);
  onCleanup(() => document.removeEventListener("pointerdown", outside, true));

  // A thread from "Ask about this" goes once focus leaves the line with
  // nothing sent and nothing typed, as the other layouts drop it on close.
  const leave = (e: FocusEvent) => {
    if (root.contains(e.relatedTarget as Node | null) || input?.value.trim()) return;
    const t = ai().thread;
    if (t.label && !t.runs.length && !t.busy && !t.queued.length && !t.error) props.store.ai.close(t.id);
  };

  return (
    <div class="ai-status-ask" data-ai-ui ref={root} onFocusOut={leave}>
      <Show when={open() && (ai().runs.length || ai().error)}>
        <section class="ai-pop ai-convo" aria-label="AI answer" onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); setOpen(false); input?.focus(); } }}>
          <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={ai().thread} send={(text) => void send(text)} other={() => input?.focus()} />
          <div class="ai-context">
            <span class="with" />
            <Show when={!ai().busy}>
              <button type="button" class="link ai-link" data-tone="quiet" onClick={() => { props.store.ai.restart(); setOpen(false); input?.focus(); }}>New conversation</button>
            </Show>
          </div>
        </section>
      </Show>
      <MessageSquare size={12} class="ai-mark" aria-hidden="true" />
      <AskField placeholder={ai().busy ? "Queue a message" : "Ask AI"} busy={ai().busy} send={send} onEscape={() => { setOpen(false); input?.blur(); }} ref={(el) => (input = el)} />
      <Show when={!open() && ai().runs.length && !ai().busy}>
        <button type="button" class="link ai-link" data-tone="quiet" onClick={() => setOpen(true)}>Answer</button>
      </Show>
      <ProposalBar store={props.store} bulkKey="status" actions={open() ? ai().proposalsOutside([ai().thread]) : ai().proposals} nav={props.nav} />
    </div>
  );
}
