// The keyboard's drag (WCAG 2.1.1). M on a focused draggable (dnd.ts)
// picks it up; the arrow keys step through the places it can land, Space
// or Enter drops it there, and Escape, Tab or a pointer press puts it back.
// Each step is said in a polite live region and written on the ghost. The
// targets' own previews (drop lines, tints, overlays) mark the place, as
// they do for a pointer. Resting on a target (opening a folder, switching
// tabs) is the pointer's alone.
import { begin, centre, dragging, dropAt, end, keyTargets, pointAt, targetOf, type DropHandlers, type Payload, type Spot } from "../dnd"
import { nextTask } from "../next_task"
import "./drag-keys.css"

interface Place { target: { el: Element; handlers: DropHandlers }; spot: Spot }

let label = ""
let at = -1
let source: HTMLElement | null = null
let dropped = false
// The Space or Enter whose release would also click the focused button.
let held: string | null = null

const shown = (el: Element) => el.getClientRects().length > 0

const tidy = (text: string | null | undefined) => (text || "").replace(/\s+/g, " ").trim()

// What a screen reader would call `el`: its label, else its text with the
// pieces spaced ("Unscheduled 13"), else for a long container its heading.
export function nameOf(el: Element) {
  const label = tidy(el.getAttribute("aria-label"))
  if (label) return label
  const by = el.getAttribute("aria-labelledby")
  const labelled = by && tidy(by.split(" ").map((id) => el.ownerDocument.getElementById(id)?.textContent).join(" "))
  if (labelled) return labelled
  const parts: string[] = []
  const walk = el.ownerDocument.createTreeWalker(el, NodeFilter.SHOW_TEXT)
  while (walk.nextNode()) parts.push(walk.currentNode.textContent || "")
  const text = tidy(parts.join(" "))
  if (text.length <= 60) return text || tidy(el.getAttribute("title"))
  return tidy(el.querySelector("h1, h2, h3, h4, [role='heading']")?.textContent) || `${text.slice(0, 57)}…`
}

// A target's own places, or else a place before each item of the dragged
// kind that belongs to it and one after the last, or else its centre.
function spotsOf(target: Place["target"], payload: Payload): Spot[] {
  if (target.handlers.spots) return target.handlers.spots(payload).map((s) => ({ ...s, label: s.label || nameOf(target.el) }))
  const kind = `[data-drag="${payload.type}"]`
  const items = [...(target.el.matches(kind) ? [target.el] : []), ...target.el.querySelectorAll(kind)]
    .filter((item) => targetOf(item) === target.el || item === target.el)
    .filter((item) => shown(item) && !(source && (source === item || source.contains(item))))
  if (!items.length) return [centre(target.el, nameOf(target.el))]
  const at = (el: Element, part: number, text: string): Spot => {
    const r = el.getBoundingClientRect()
    return { x: r.left + r.width * part, y: r.top + r.height * part, label: text, el }
  }
  const last = items[items.length - 1]
  return [...items.map((item) => at(item, 0.25, `Before ${nameOf(item)}`)), at(last, 0.75, `After ${nameOf(last)}`)]
}

function places(): Place[] {
  const d = dragging()
  if (!d) return []
  return keyTargets().filter((t) => shown(t.el)).flatMap((target) => spotsOf(target, d.payload).map((spot) => ({ target, spot })))
}

function region(doc: Document) {
  let live = doc.querySelector<HTMLElement>(":scope > body > .drag-keys-live")
  if (!live) {
    live = doc.createElement("div")
    live.className = "drag-keys-live sr-only"
    live.setAttribute("role", "status")
    live.setAttribute("aria-live", "polite")
    doc.body.append(live)
  }
  return live
}

export function say(text: string, doc = source?.ownerDocument || document) {
  region(doc).textContent = text
}

export function pickUp(payload: Payload, text: string, el: HTMLElement, key: string) {
  if (dragging()) return
  begin(payload, text, el, undefined, false, true)
  const d = dragging()!
  d.ended = finished
  label = text
  source = el
  at = -1
  dropped = false
  held = key === "m" ? null : key === " " ? " " : "Enter"
  const win = el.ownerDocument.defaultView!
  win.addEventListener("keydown", onKey, true)
  win.addEventListener("keyup", onKeyUp, true)
  const r = el.getBoundingClientRect()
  d.ghost.style.transform = `translate(${Math.max(4, r.left)}px, ${r.bottom + 4}px)`
  const count = places().length
  if (!count) {
    say(`Nowhere to move ${text} on this screen.`)
    dropped = true
    end()
    return
  }
  say(`Moving ${text}. ${count === 1 ? "1 place" : `${count} places`}: arrow keys pick one, Space drops, Escape cancels.`)
}

function go(index: number) {
  let list = places()
  if (!list.length) return
  at = Math.max(0, Math.min(list.length - 1, index))
  list[at].spot.el?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
  // Scrolling moves the places, so they are read again.
  list = places()
  const place = list[Math.min(at, list.length - 1)]
  pointAt(place.target, place.spot)
  const d = dragging()
  if (d) d.ghost.dataset.where = place.spot.label
  say(`${place.spot.label}, ${at + 1} of ${list.length}`)
}

function drop() {
  const list = places()
  const place = at >= 0 ? list[Math.min(at, list.length - 1)] : undefined
  if (place) pointAt(place.target, place.spot)
  dropped = dropAt(place?.spot ?? null)
  if (dropped) say(`Dropped ${label}: ${place!.spot.label}.`)
}

function onKey(e: KeyboardEvent) {
  if (!dragging()?.keys) return
  if (e.key === "Shift" || e.key === "Control" || e.key === "Alt" || e.key === "Meta") return
  // Tab puts the item back and moves focus on as usual.
  if (e.key === "Tab") return end()
  e.preventDefault()
  e.stopImmediatePropagation()
  const count = () => places().length
  if (e.key === "ArrowDown" || e.key === "ArrowRight") go(at < 0 ? 0 : at + 1)
  else if (e.key === "ArrowUp" || e.key === "ArrowLeft") go(at < 0 ? count() - 1 : at - 1)
  else if (e.key === "Home") go(0)
  else if (e.key === "End") go(count() - 1)
  else if (e.key === " " || e.key === "Enter") {
    if (!e.repeat) held = e.key
    drop()
  } else if (e.key === "Escape") end()
}

function onKeyUp(e: KeyboardEvent) {
  if (e.key !== held) return
  held = null
  e.preventDefault()
  e.stopImmediatePropagation()
}

function finished() {
  const el = source
  const win = el?.ownerDocument.defaultView || window
  // The keyup listener stays, idle until a held key: the release of the
  // Space or Enter that dropped comes after this.
  win.removeEventListener("keydown", onKey, true)
  if (!dropped) say(`${label} put back. Nothing moved.`)
  source = null
  // A drop can draw the moved row again: focus goes to it, by its record.
  nextTask(() => {
    if (!el) return
    const doc = el.ownerDocument
    if (doc.activeElement && doc.activeElement !== doc.body) return
    const ref = el.dataset.ref
    const again = el.isConnected ? el : ref ? [...doc.querySelectorAll<HTMLElement>("[data-ref]")].find((n) => n.dataset.ref === ref) : undefined
    again?.focus()
  })
}
