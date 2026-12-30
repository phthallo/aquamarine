import { createEffect, onCleanup } from "solid-js"
import type { Placement } from "@floating-ui/dom"

import { anchor } from "./anchored"

// How long a mouse rests on the control before the tooltip shows.
const DELAY = 300
// How long the tooltip stays after the mouse leaves, so it can cross the gap
// onto the tooltip (WCAG 1.4.13).
const LINGER = 150
// Moving onto another control while a tooltip shows, or this soon after it
// hid, shows that control's tooltip at once, as along a column of icons.
const WARM = 300

let shown: { el: HTMLElement; node: HTMLElement; stop: () => void } | null = null
let hiddenAt = -Infinity

function hide(el?: HTMLElement) {
  if (!shown || (el && shown.el !== el)) return
  shown.stop()
  shown.node.remove()
  shown = null
  hiddenAt = performance.now()
}

function focusVisible(el: HTMLElement) {
  try {
    return el.matches(":focus-visible")
  } catch {
    return true
  }
}

// A tooltip for a control that shows less than it means, such as a dot in
// place of a count. It shows on hover with a mouse or pen and on keyboard
// focus, never from a touch. Escape hides it and does nothing else, so the
// pane, menu or dialog around it takes a second one. It is drawn on the body,
// so a parent that clips doesn't cut it. Screen readers skip it: put the same
// words in the control's accessible name. Empty `text` shows nothing.
// Call it from the control's ref. Answers how to show and hide it, for a
// control that also shows it on a held finger.
export function tip(el: HTMLElement, text: () => string, placement: Placement = "bottom") {
  let timer: ReturnType<typeof setTimeout> | undefined
  const cancel = () => clearTimeout(timer)
  const show = () => {
    cancel()
    const words = text()
    // A popover the control opened covers the same place.
    if (!words || el.getAttribute("aria-expanded") === "true") return
    hide()
    const node = document.createElement("div")
    node.className = "tip"
    node.setAttribute("role", "tooltip")
    node.setAttribute("aria-hidden", "true")
    node.textContent = words
    node.addEventListener("pointerenter", cancel)
    node.addEventListener("pointerleave", leave)
    document.body.append(node)
    shown = { el, node, stop: anchor(el, node, placement) }
  }
  const off = () => {
    cancel()
    hide(el)
  }
  const enter = (e: PointerEvent) => {
    if (e.pointerType === "touch") return
    cancel()
    if (shown?.el === el) return
    if (shown || performance.now() - hiddenAt < WARM) show()
    else timer = setTimeout(show, DELAY)
  }
  function leave(e: PointerEvent) {
    if (e.pointerType === "touch") return
    cancel()
    if (shown?.el === el) timer = setTimeout(() => hide(el), LINGER)
  }
  const focus = () => {
    if (focusVisible(el)) show()
  }
  const key = (e: KeyboardEvent) => {
    if (e.key !== "Escape" || e.isComposing || shown?.el !== el) return
    off()
    e.preventDefault()
    e.stopPropagation()
  }
  el.addEventListener("pointerenter", enter)
  el.addEventListener("pointerleave", leave)
  el.addEventListener("pointerdown", off)
  el.addEventListener("focus", focus)
  el.addEventListener("blur", off)
  document.addEventListener("keydown", key, true)
  createEffect(() => {
    const words = text()
    if (shown?.el !== el) return
    if (words) shown.node.textContent = words
    else hide(el)
  })
  onCleanup(() => {
    off()
    el.removeEventListener("pointerenter", enter)
    el.removeEventListener("pointerleave", leave)
    el.removeEventListener("pointerdown", off)
    el.removeEventListener("focus", focus)
    el.removeEventListener("blur", off)
    document.removeEventListener("keydown", key, true)
  })
  return { show, hide: off }
}
