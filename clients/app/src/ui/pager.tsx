import { createSignal, onCleanup, onMount, Show } from "solid-js"
import { ChevronLeft, ChevronRight } from "lucide-solid"

import { Button } from "~/ui/button"
import { cn } from "~/lib/utils"
import { motionOff } from "../eink"
import { ROW } from "../keys"
import { textScale } from "../text_size"
import "../styles/notes.css"

// Item paging, for screens drawn a page at a time instead of scrolled, as on
// an e-ink display. The first page may hold fewer items than the rest (a
// header row takes its space), so pages are counted from both sizes.
export interface PageSizes { first: number; rest: number }

export function pageCount(items: number, sizes: PageSizes) {
  if (items <= sizes.first) return 1
  return 1 + Math.ceil((items - sizes.first) / Math.max(1, sizes.rest))
}

// The page that holds item `index`. After a resize changes the sizes, the
// page that holds the item shown first before it keeps that item in view.
export function pageOf(index: number, sizes: PageSizes) {
  if (index < sizes.first) return 0
  return 1 + Math.floor((index - sizes.first) / Math.max(1, sizes.rest))
}

// The index of the first item on `page`.
export function pageStart(page: number, sizes: PageSizes) {
  return page <= 0 ? 0 : sizes.first + (page - 1) * sizes.rest
}

// Previous, "Page N of M" and Next. `page` counts from 0. `count` replaces
// the page count, as a calendar shows the hours on the page. Bottom chrome:
// a status note that would cover it moves up off it (notify.ts).
export const PageBar = (props: {
  page: number; pages: number; onPage: (page: number) => void;
  label?: string; previous?: string; next?: string; count?: string; class?: string;
  ref?: (el: HTMLElement) => void
}) => (
  <nav ref={(el) => props.ref?.(el)} class={cn("page-bar", props.class)} aria-label={props.label ?? "Pages"} data-bottom-chrome>
    <Button variant="outline" disabled={props.page <= 0} onClick={() => props.onPage(props.page - 1)}>
      <ChevronLeft aria-hidden="true" />{props.previous ?? "Previous"}
    </Button>
    <span class="page-bar-count" aria-live="polite">{props.count ?? `Page ${props.page + 1} of ${props.pages}`}</span>
    <Button variant="outline" disabled={props.page >= props.pages - 1} onClick={() => props.onPage(props.page + 1)}>
      {props.next ?? "Next"}<ChevronRight aria-hidden="true" />
    </Button>
  </nav>
)

// Shown whole on one page where they fit in the pane: a row of a list or a
// table, a control and a picture. Everything else is cut between its lines.
const WHOLE = `.vcard, ${ROW}, tr, img, svg, canvas, video, iframe, button, input, textarea, select`
// A flex or grid box up to this height is a row as well, and so are an empty
// line and a word of ink.
const ROW_HEIGHT = 120
// Less than this over an edge is rounding, not a line cut in half.
const SLACK = 1.5
// A page holds at least a row with its second line. In a lower pane a row
// would take several pages, so it scrolls without a bar.
const LEAST_PAGE = 72

const crosses = (r: DOMRect, edge: number) => r.top < edge - SLACK && r.bottom > edge + SLACK

// The top of the highest line or whole item in `el` that `edge` cuts through,
// or null. Both are in client pixels; `room` is the height of a page.
function cutThrough(el: Element, edge: number, room: number): number | null {
  let top: number | null = null
  const take = (at: number | null) => { if (at != null && (top == null || at < top)) top = at }
  for (const child of el.childNodes) {
    if (child instanceof Text) {
      if (!child.data.trim()) continue
      const range = document.createRange()
      range.selectNodeContents(child)
      if (!range.getClientRects || !crosses(range.getBoundingClientRect(), edge)) continue
      for (const line of range.getClientRects()) if (crosses(line, edge)) take(line.top)
    } else if (child instanceof Element) {
      const r = child.getBoundingClientRect()
      // `display: contents` has no box of its own, but what is in it has.
      if (!crosses(r, edge)) { if (!r.height && getComputedStyle(child).display === "contents") take(cutThrough(child, edge, room)); continue }
      const style = getComputedStyle(child)
      if (/sticky|fixed/.test(style.position)) continue
      const whole = child.matches(WHOLE) ? r.height <= room : r.height <= ROW_HEIGHT && (/flex|grid/.test(style.display) || !child.textContent)
      take(whole ? r.top : cutThrough(child, edge, room))
    }
  }
  return top
}

// Where the page that starts at `start` has to end at the latest `end`, so
// that no line is cut. Something taller than the page is cut at `end`.
function pageEnd(scroller: HTMLElement, ink: DOMRect[], start: number, end: number) {
  const zero = scroller.getBoundingClientRect().top + scroller.clientTop - scroller.scrollTop
  for (let at = end; ;) {
    const tops = ink.filter((r) => crosses(r, zero + at)).map((r) => r.top)
    const line = cutThrough(scroller, zero + at, scroller.clientHeight)
    if (line != null) tops.push(line)
    if (!tops.length) return at
    const top = Math.floor(Math.min(...tops) - zero)
    if (top <= start + SLACK) return at
    at = top
  }
}

function boxOf(node: Text | Element, from = 0) {
  if (node instanceof Element) return node.getBoundingClientRect()
  const range = document.createRange()
  range.setStart(node, from)
  range.setEnd(node, from ? Math.min(from + 1, node.length) : node.length)
  return range.getBoundingClientRect()
}

// The first text or whole item of `el` that ends under `top`.
function firstUnder(el: Element, top: number): Text | Element | null {
  for (const child of el.childNodes) {
    const text = child instanceof Text
    if (text ? !child.data.trim() : !(child instanceof Element)) continue
    const node = child as Text | Element
    const r = boxOf(node)
    if (r.bottom <= top + SLACK && (r.height || text || getComputedStyle(node as Element).display !== "contents")) continue
    const found = node instanceof Text || node.matches(WHOLE) || (r.height && !node.textContent) ? node : firstUnder(node, top)
    if (found) return found
  }
  return null
}

// What a page starts with, to find it again once the content has changed.
interface Anchor { node: Text | Element; from: number; words: string }

function anchorAt(el: HTMLElement, top: number): Anchor | null {
  const node = firstUnder(el, top)
  if (!(node instanceof Text)) return node && { node, from: 0, words: "" }
  let from = 0
  for (let end = node.length - 1; from < end;) {
    const mid = (from + end) >> 1
    if (boxOf(node, mid || 1).bottom <= top + SLACK) from = mid + 1
    else end = mid
  }
  return { node, from, words: node.data.slice(from).trim().slice(0, 24) }
}

// Where the anchor's words are once they were drawn again, as when a note
// goes from Read to Edit: of the same words, the ones nearest to `part` of
// the way down. Source mode draws only the lines around the ones in view, so
// words much further away are others.
const NEARBY = 0.1

function redrawn(el: HTMLElement, { words }: Anchor, part: number): Anchor | null {
  let best: Anchor | null = null, distance = NEARBY
  const zero = el.getBoundingClientRect().top - el.scrollTop
  const texts = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (words && texts.nextNode()) {
    const node = texts.currentNode as Text
    for (let from = node.data.indexOf(words); from >= 0; from = node.data.indexOf(words, from + 1)) {
      const away = Math.abs((boxOf(node, from).top - zero) / el.scrollHeight - part)
      if (away < distance) { distance = away; best = { node, from, words } }
    }
  }
  return best
}

// The caret's box while it is in an editor in `el`.
function caretBox(el: HTMLElement): DOMRect | null {
  const selection = getSelection()
  const node = selection?.focusNode
  if (!node || !el.contains(node) || !(document.activeElement as HTMLElement | null)?.isContentEditable) return null
  const range = document.createRange()
  range.setStart(node, selection.focusOffset)
  // An empty line has no box for the caret, so its block stands for it.
  const at = node instanceof Element ? node.childNodes[selection.focusOffset] ?? node : node.parentElement
  return range.getClientRects?.()[0] ?? (at instanceof Element ? at : at?.parentElement)?.getBoundingClientRect() ?? null
}

// The pane that Page Up and Page Down turn while nothing has the focus.
let lastTurned: HTMLElement | null = null

// Where a screen was left, by its entry in the history, for Back.
const left = new Map<string, { anchor: Anchor; part: number }>()
const entry = () => `${window.navigation?.currentEntry?.key} ${location.hash}`

// Pages through a scrolling pane by whole lines, for a display that redraws
// slowly. Shown only while the pane's content is taller than the pane. What
// is under a page's last line is clipped until its page is turned to
// (data-paged holds that height), and the last page has room under it
// (--page-room), so each page starts where the one before it ended. `foot`
// finds what stays in place over the end of the pane and covers a page's end
// there, so nothing is clipped.
export function ScrollPageBar(props: { scroller: HTMLElement; foot?: (() => HTMLElement | null | undefined) | undefined }) {
  const s = props.scroller
  const foot = () => Math.min(props.foot?.()?.offsetHeight ?? 0, s.clientHeight / 2)
  const [state, setState] = createSignal({ page: 0, pages: 1 })
  let bar: HTMLElement | undefined
  let starts = [0]
  // Where the pane was last put, and a page start off the usual ones, where
  // something other than the bar scrolled to.
  let at = 0, extra = 0, room = 0, lift = 0
  // The bar's height, kept while it isn't shown.
  let barHeight = 73, low = false
  // What is at the top of the page shown, and how far down the content it is.
  let anchor: Anchor | null = null, part = 0
  // How often the words at the top were looked for in a new drawing.
  let sought = 0
  // When a key was last pressed in the pane, and when its editor was given the
  // focus without one since.
  let typed = 0, given = 0
  // Whether the caret or the focused control was on the page shown.
  let held = false
  let pressed = false, roaming = false, waiting = false
  let timer: ReturnType<typeof setTimeout> | undefined
  let frame = 0

  // The caret's place in the text when the page was last shown.
  let caret = ""
  const places = new WeakMap<Node, number>()
  let nodes = 0
  const caretPlace = () => {
    const { focusNode, focusOffset } = getSelection() ?? {}
    if (!focusNode) return ""
    if (!places.has(focusNode)) places.set(focusNode, nodes++)
    return `${places.get(focusNode)} ${focusOffset}`
  }

  const pageEndAt = (page: number) => starts[page + 1] ?? Infinity
  const inPane = (r: DOMRect) => r.top - s.getBoundingClientRect().top - s.clientTop + s.scrollTop
  // Where the caret is, or the focused control, unless it stays in place as
  // the pane scrolls.
  const spot = () => {
    const focused = document.activeElement
    if (!(focused instanceof HTMLElement) || focused === s || !s.contains(focused) || focused.closest(".find-slot, .today-tray, [role=dialog]")) return null
    const r = focused.isContentEditable ? caretBox(s) : focused.getBoundingClientRect()
    return r?.height && r.height <= s.clientHeight ? inPane(r) + Math.min(r.height / 2, 8) : null
  }
  const pageAt = (y: number) => Math.max(0, starts.filter((start) => start <= y + SLACK).length - 1)

  // Lays the pages out from the top, with one more start at `extra`.
  const layout = () => {
    const view = s.clientHeight - foot()
    const last = s.querySelector<HTMLElement>(":scope > :last-child")
    const end = s.scrollHeight - room - foot() - (last ? parseFloat(getComputedStyle(last).paddingBottom) || 0 : 0)
    starts = [0]
    // The height the pane has without the bar decides whether it is needed.
    const shown = bar?.offsetHeight ?? 0
    if (shown) barHeight = shown
    const free = s.clientHeight + shown + lift - covered()
    const page = free - barHeight
    low = page - Math.min(props.foot?.()?.offsetHeight ?? 0, page / 2) < LEAST_PAGE * textScale()
    if (low || view <= 0 || s.scrollHeight - room <= free + 1) { extra = 0; return }
    const ink = [...s.querySelectorAll(".ink-group")].map((g) => g.getBoundingClientRect()).filter((r) => r.height <= ROW_HEIGHT)
    for (let start = 0; ;) {
      let next = start + view >= end ? end : pageEnd(s, ink, start, start + view)
      if (extra > start + SLACK && extra < next - SLACK) next = extra
      if (next >= end - SLACK) break
      starts.push((start = Math.max(next, start + 1)))
    }
  }

  // What the editor's docked toolbar, the find sheet and the keyboard cover
  // of the pane and the bar.
  const covered = () => {
    const bottom = s.parentElement!.getBoundingClientRect().bottom
    const tops = [...document.querySelectorAll(".format-menu.docked, .find-sheet")].map((el) => el.getBoundingClientRect().top)
    tops.push(innerHeight - (parseFloat(document.documentElement.style.getPropertyValue("--kb-inset")) || 0))
    return Math.max(0, Math.round(bottom - Math.min(...tops)))
  }

  const show = (page: number) => {
    const paged = starts.length > 1
    const view = s.clientHeight
    const lost = !!anchor && !anchor.node.isConnected && sought < 3
    at = paged ? starts[page]! : s.scrollTop
    const content = s.scrollHeight - room
    room = paged ? Math.max(0, Math.ceil(starts.at(-1)! + view - content)) : 0
    s.style.setProperty("--page-room", `${room}px`)
    if (paged && Math.abs(s.scrollTop - at) > 0.5) s.scrollTop = at
    const hidden = foot() ? 0 : Math.max(0, Math.round(at + view - pageEndAt(page)))
    if (low) delete s.dataset.paged
    else s.dataset.paged = `${hidden}`
    s.style.clipPath = hidden ? `inset(0 0 ${hidden}px)` : ""
    lift = paged ? covered() : 0
    setState({ page, pages: starts.length })
    if (bar) bar.style.marginBottom = `${lift}px`
    // Between two drawings of a note its words are still to come.
    if (!lost) {
      anchor = (paged || low) && at ? anchorAt(s, s.getBoundingClientRect().top + s.clientTop) : null
      part = at / content
      sought = 0
    }
    caret = caretPlace()
    const y = spot()
    held = !lost && y != null && y >= at && y < pageEndAt(page)
  }

  // The text in view stays there when the content or the pane changes, on a
  // page of its own if it has to. The caret stays in view too.
  const measure = (moved = false) => {
    clearTimeout(timer)
    if (!s.clientHeight) return
    if (pressed) { waiting = true; return }
    roaming = waiting = false
    extra = 0
    layout()
    let top = s.scrollTop
    if (anchor && !moved) {
      if (!anchor.node.isConnected) anchor = redrawn(s, anchor, part) ?? anchor
      if (anchor.node.isConnected) top = inPane(boxOf(anchor.node, anchor.from))
      else if (!anchor.words) anchor = null
      else if (starts.length > 1) { sought++; top = part * (s.scrollHeight - room) }
    } else anchor = null
    if (starts.length > 1 && !starts.some((start) => Math.abs(start - top) <= SLACK)) {
      extra = pageEnd(s, [], 0, Math.floor(top))
      layout()
    }
    const y = held ? spot() : null
    const page = pageAt(extra || top)
    show(y != null && (y < starts[page]! || y >= pageEndAt(page)) ? pageAt(y) : page)
  }
  const later = (moved = false) => { clearTimeout(timer); timer = setTimeout(() => measure(moved), 150) }

  // To the page with the caret, when an editor or a key moved it off this one.
  const follow = () => {
    const y = starts.length > 1 && !pressed ? spot() : null
    if (y == null || (y >= at && y < pageEndAt(state().page) && Math.abs(s.scrollTop - at) <= SLACK)) return
    anchor = null
    show(pageAt(y))
  }

  const onScroll = () => {
    if (low) return later(true)
    if (starts.length < 2 || Math.abs(s.scrollTop - at) <= SLACK) return
    // Shorter content moves the pane as well, as while a note is drawn again.
    if (s.scrollTop < at && s.scrollTop >= s.scrollHeight - s.clientHeight - SLACK) return measure()
    if (pressed) roaming = true
    if (!roaming && caretBox(s)) {
      // Lines that came from elsewhere move the pane too, but not the caret.
      if (performance.now() - given < 300 || caret === caretPlace()) measure()
      else follow()
    }
    // A finger, and a scroll drawn in steps, come to rest first.
    else if (roaming || !motionOff()) { s.style.clipPath = ""; later(true) }
    else { held = false; measure(true) }
  }

  const turn = (page: number) => {
    lastTurned = s
    const back = page < state().page
    const from = at
    anchor = null
    if (back) extra = 0
    layout()
    // Back from a page off the usual ones: to the page that ends where it starts.
    const full = from - s.clientHeight + foot()
    if (back && full > 0 && !starts.some((start) => Math.abs(start - from) <= SLACK)) {
      for (let y = full; extra < full; y += 8) extra = pageEnd(s, [], 0, y)
      layout()
    }
    const next = starts.findIndex((start) => start > from + SLACK)
    show(back ? pageAt(from - 2 * SLACK) : next < 0 ? starts.length - 1 : next)
  }

  const onKey = (e: KeyboardEvent) => {
    const target = e.target as Element
    const step = { PageDown: 1, PageUp: -1, Home: -Infinity, End: Infinity }[e.key]
    if (!step || e.defaultPrevented || e.altKey || e.ctrlKey || e.metaKey || e.shiftKey || starts.length < 2 || !s.clientHeight) return
    if (target === document.body ? lastTurned !== s : !s.parentElement!.contains(target)) return
    const editor = target.closest<HTMLElement>("[contenteditable=true]")
    // Home and End belong to a field, a row of a list and tabs.
    const own = target.closest(Number.isFinite(step) ? "select, [role=listbox], [role=menu], [role=dialog]" : `[role], input, textarea, select, [contenteditable=true], ${ROW}`)
    if (own && s.contains(own)) return
    e.preventDefault()
    e.stopPropagation()
    if (Number.isFinite(step)) turn(state().page + step)
    else { extra = 0; anchor = null; layout(); show(step < 0 ? 0 : starts.length - 1) }
    if (!editor) return
    // The caret goes along, or the next letter would turn the page back.
    const box = s.getBoundingClientRect()
    const caret = document.caretRangeFromPoint?.(editor.getBoundingClientRect().left + 4, Math.max(box.top, editor.getBoundingClientRect().top) + 12)
    typed = 0
    if (caret && editor.contains(caret.startContainer)) getSelection()?.collapse(caret.startContainer, caret.startOffset)
  }

  onMount(() => {
    lastTurned = s
    const sizes = new ResizeObserver(() => measure())
    const watch = () => { sizes.disconnect(); sizes.observe(s); for (const child of [...s.children, props.foot?.()]) if (child) sizes.observe(child) }
    // Screens swap the pane's children, so the new ones are watched too.
    const swaps = new MutationObserver(watch)
    swaps.observe(s, { childList: true })
    watch()
    const press = () => { pressed = true }
    const release = () => {
      pressed = false
      // After the click that ends the press, so the bar doesn't move under it.
      if (waiting || roaming) later(roaming)
    }
    const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => { if (starts.length > 1 ? covered() !== lift : covered()) measure() }) }
    // A finger that scrolls ends its pointer, but not its touch.
    const onPointer = (e: PointerEvent) => {
      if (e.type === "pointerdown") { press(); if (s.parentElement?.contains(e.target as Node)) lastTurned = s }
      else if (e.type === "pointerup" || e.pointerType !== "touch") release()
    }
    const onTouch = (e: TouchEvent) => { if (e.touches.length) press(); else release() }
    const on = (target: EventTarget, types: string, run: (e: never) => void, options: AddEventListenerOptions = { capture: true, passive: true }) => {
      for (const type of types.split(" ")) {
        target.addEventListener(type, run as EventListener, options)
        onCleanup(() => target.removeEventListener(type, run as EventListener, options))
      }
    }
    on(s, "scroll", onScroll, { passive: true })
    on(s, "wheel", () => { roaming = true })
    on(document, "pointerdown pointerup pointercancel", onPointer)
    on(document, "touchstart touchend touchcancel", onTouch)
    on(document, "selectionchange", () => { if (performance.now() - typed < 500 && caretBox(s)) follow() })
    on(s, "keydown beforeinput", () => { typed = performance.now(); given = 0 })
    // An editor that takes the focus keeps the page; typing goes to its caret.
    on(s, "focusin", (e: FocusEvent) => {
      typed = 0
      if ((e.target as HTMLElement).isContentEditable) given = performance.now()
      // A heading is given the focus when what had it is gone (focus_return.ts).
      else if (!(e.target as HTMLElement).matches("h1, h2")) follow()
    })
    on(document, "focusin focusout", soon)
    if (window.visualViewport) on(window.visualViewport, "resize", soon)
    on(document, "keydown", onKey, { capture: true })
    const visit = s.matches(".main") ? entry() : ""
    const back = left.get(visit)
    if (back) ({ anchor, part } = back)
    measure()
    onCleanup(() => {
      // A page that starts with a picture or a row has no words to look for.
      if (visit && anchor) left.set(visit, { anchor: { node: new Text(), from: 0, words: anchor.words || "\0" }, part })
      else left.delete(visit)
      sizes.disconnect()
      swaps.disconnect()
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      if (lastTurned === s) lastTurned = null
      delete s.dataset.paged
      s.style.clipPath = ""
      s.style.removeProperty("--page-room")
    })
  })
  return (
    <Show when={state().pages > 1}>
      <PageBar ref={(el) => { bar = el }} class="scroll-page-bar" page={state().page} pages={state().pages} onPage={turn} />
    </Show>
  )
}
