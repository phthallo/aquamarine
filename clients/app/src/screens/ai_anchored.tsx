import { createEffect, createSignal, For, on, onCleanup, Show, type JSX } from "solid-js";
import { ChevronUp, Crosshair, Maximize2, MessageSquare, X } from "lucide-solid";
import { addText, Composer } from "~/ui/composer";
import { IconButton } from "~/ui/icon-button";
import { cn } from "~/lib/utils";
import type { Store } from "../store";
import type { Nav } from "./shell";
import type { Thread } from "../ai_session";
import { motionOff } from "../eink";
import { hasContent, mergeContext, sameRoute } from "../ai_session";
import { useStore } from "../solid";
import { signalPer } from "../signal_per";
import { describe } from "./ai_bar";
import { Sealed, ThreadBody } from "./ai_answer";
import { REF_KEYS } from "../ai_refs";
import { screenContext } from "../screen_context";
import { placedViews } from "../extensions/placed";
import { attrIs, contextAt, findWords, type Pointed, type Words } from "../point_context";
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
export type Register = (focus: (prepared?: string) => void, point: (targets: Pointed[], again?: boolean) => void, ask: (text: string, field: Element) => void) => void;

// Every AI surface carries `data-ai-ui`: the shell keeps its shortcuts out
// of them, and dropping a new thread never lands on one.
const outsideAi = (el: Element | null) => !!el && !el.closest("[data-ai-ui]");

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
const STACK_SHOWN = 2;
const PILL_PLACE = ["--ai-pill-bottom", "--ai-pill-right", "--ai-pill-width"];

type Box = { x: number; y: number; w: number; h: number };
const overlaps = (a: Box, b: Box) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

export function AnchoredAi(props: { store: Store; nav: Navigate; route: () => string; register: Register; onExpand: (thread: string) => void; chatOpen: boolean }) {
  const store = useStore(props.store);
  const ai = () => store().ai;
  const context = () => screenContext(props.route());
  const cards = new Map<string, HTMLElement>();
  const moved = new Map<string, { x: number; y: number }>();
  const anchors = new Map<string, Element>();
  const wordsOf = new Map<string, Words>();
  // Threads asked from the header's field, whose cards hang under it.
  const hung = new Set<string>();
  // Where each card was last put, and what it was last pointed at.
  const placed = new Map<string, { x: number; y: number }>();
  const found = new Map<string, { key: string; els: Element[] }>();
  const shown = () => ai().threads.filter(hasContent);
  let pill: HTMLTextAreaElement | undefined;
  let wires!: SVGSVGElement;
  let ghost: SVGPathElement | null = null;
  let dropEl: Element | null = null;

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
      const lines = targets.map((e) => ({ el: e, r: e.getBoundingClientRect() })).filter(({ r }) => r.width && r.bottom > 0 && r.top < vh && r.right > 0 && r.left < vw);
      const rects = lines.map((l) => l.r);
      const stack = el.querySelector<HTMLElement>(".ai-card-stack")?.offsetHeight || 0;
      return [{ t, el, targets, lines, rects, w: el.offsetWidth, h: el.offsetHeight, stack }];
    });

    // Cards with nothing to point at yet stack upward from the pill.
    const bar = pill?.isConnected ? pill.closest(".ai-pill-ask")?.getBoundingClientRect() : undefined;
    const side = document.querySelector(".side")?.getBoundingClientRect();
    const minX = side && side.width && side.right > 0 && side.right < vw / 2 ? side.right + EDGE : EDGE;
    let stackTop = bar ? bar.top - CARD_GAP / 2 : 0;

    let d = "", dashed = "", dots = "";
    let free = 0;
    // An open change-mark popover (note_marks.tsx) keeps its place; cards
    // step past it, and a line to a block with a mark ends at the mark.
    const pop = document.querySelector(".mark-pop")?.getBoundingClientRect();
    const boxes: Box[] = pop?.width ? [{ x: pop.left - EDGE, y: pop.top - EDGE, w: pop.width + 2 * EDGE, h: pop.height + 2 * EDGE }] : [];
    const markDots = [...document.querySelectorAll(".mark-dot")].map((e) => e.getBoundingClientRect());
    const byId = new Map<string, Box>();
    for (const m of measured) {
      const { t, w, h, rects } = m;
      const pin = moved.get(t.id);
      // A card whose targets scrolled away waits by the pill, where its link
      // leads back to them; one whose targets went stays where it was.
      const hangs = hung.has(t.id) && rects.length > 0;
      let pos = pin || (hangs ? { x: rects[0]!.left, y: rects[0]!.bottom + 6 } : rects.length ? place(rects, w, vw, minX) : m.targets.length ? undefined : placed.get(t.id));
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
      // An extension's page that shows the changes among its entries gets no line.
      if (!hangs) for (const { el, r } of m.lines) {
        if (placedViews(props.store).some((v) => v.frame === el)) continue;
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
    for (const m of [cards, moved, anchors, placed, found, wordsOf, hung]) m.delete(id);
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
    if (pointed.words) wordsOf.set(thread.id, pointed.words);
    if (at) moved.set(thread.id, at);
    queueMicrotask(() => cards.get(thread.id)?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  // Ctrl+J and "Ask about this": one thread about every record given, its
  // card beside the first, with a line to each of the others.
  function point(targets: Pointed[], again = false) {
    const [first, ...rest] = targets;
    if (!first) return;
    // Pointed again at the record an empty card is about, Ctrl+J closes that card.
    const current = props.store.ai.thread;
    if (again && !rest.length && first.anchor && current.anchor === first.anchor && !hasContent({ ...current, label: "" })) {
      props.store.ai.close(current.id);
      return;
    }
    const context = rest.reduce((c, p) => mergeContext(c, p.context), first.context);
    open({ ...first, context }, undefined, undefined, rest);
    flash(targets.flatMap((p) => (p.el ? [p.el] : [])));
  }

  function close(t: Thread) {
    props.store.ai.close(t.id);
    pill?.focus();
  }

  function askFrom(text: string, field: Element) {
    const thread = props.store.ai.branch({ route: props.route() });
    anchors.set(thread.id, field);
    hung.add(thread.id);
    void props.store.ai.ask(text, context(), thread.id);
    requestAnimationFrame(() => cards.get(thread.id)?.querySelector<HTMLTextAreaElement>("textarea")?.focus());
  }

  props.register((prepared) => {
    if (pill && prepared) addText(pill, prepared);
    else pill?.focus();
  }, point, askFrom);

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
      {/* The conversation opened in full has its own field where the pill would sit. */}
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
  const send = (text: string) => props.store.ai.ask(text, screenContext(props.route()), t.id);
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
          <IconButton class="x" label="Open in AI" onClick={props.expand}><Maximize2 size={14} /></IconButton>
        </Show>
        <IconButton class="x" label="Close" title="Close (Esc)" onClick={props.close}><X size={14} /></IconButton>
      </header>
      <Sealed store={props.store} thread={t} />
      <div class="ai-card-body">
        <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={t} send={(text) => void send(text)} other={() => input.focus()} leave={() => props.store.ai.close(t.id)} history={[historyOpen, setHistoryOpen]} narrow />
      </div>
      <AskField placeholder={(store(), t.runs.length) ? "Reply" : t.label ? "Ask about this" : `Ask about ${title()}`} busy={(store(), t.busy)} send={send} onEscape={escape} ref={(el) => (input = el)} label="Reply" />
      <button type="button" class="ai-knob" title="Drag onto anything to ask about it in a new thread" aria-label="New thread about something on the screen"
        onPointerDown={props.branch} onKeyDown={(e) => { if (e.key === "Enter" || e.key === " ") { e.preventDefault(); props.branchHere(); } }}><Crosshair size={14} /></button>
    </section>
  );
}
