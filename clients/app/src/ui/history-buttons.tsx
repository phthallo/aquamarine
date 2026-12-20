import { Show } from "solid-js"
import { ArrowLeft, ArrowRight } from "lucide-solid"
import { IconButton, type IconButtonSize } from "./icon-button"
import { canGoBack, canGoForward, pushRoute, restartHistory, watchHistory } from "../history_nav"
import { confirm } from "../screens/confirm"
import css from "../styles/history_buttons.css?inline"

// Added here rather than imported as a file, which would put one more chunk
// name in the shell's startup code. Added on first render, not at import:
// android.ts imports this module for closeLayer, and tests import it without
// a document.
let styled = false
function addStyle() {
  if (styled || typeof document === "undefined") return
  styled = true
  document.head.append(Object.assign(document.createElement("style"), { textContent: css }))
}

// Back and Forward, from these buttons, the desktop keys and mouse buttons,
// and Android's Back (android.ts). Loaded only where they show. A step first
// closes what is open on top, and asks before it drops an extension form's
// changes.

// Dialogs, sheets, menus and the drawer all close on Escape. Kobalte marks
// a layer that is animating closed with data-closed. An extension frame
// with a menu open carries data-open-layer (frame_host.ts).
const OPEN_LAYER = "dialog[open], [role=dialog], [role=alertdialog], [role=menu], [aria-expanded=true][aria-label='Open sidebar'], [data-open-layer]"
const openLayers = () => [...document.querySelectorAll(OPEN_LAYER)].filter((el) => !el.hasAttribute("data-closed")).length

// Whether Escape closed a layer. A layer that ignores Escape does not hold
// the step.
export function closeLayer(): boolean {
  const open = openLayers()
  if (!open) return false
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
  target.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }))
  return openLayers() < open
}

// Whether a changed extension form holds the step while it asks, as its own
// Cancel does. `retry` runs after Discard.
export function holdUnsaved(retry: () => void): boolean {
  const unsaved = [...document.querySelectorAll<HTMLElement>("[data-unsaved]")].find((el) => typeof el.checkVisibility !== "function" || el.checkVisibility())
  if (!unsaved) return false
  void confirm("Discard changes?", { action: "Discard", danger: true }).then((ok) => {
    if (!ok) return
    unsaved.removeAttribute("data-unsaved")
    retry()
  })
  return true
}

export function historyBack() {
  if (closeLayer() || holdUnsaved(historyBack)) return
  if (canGoBack()) history.back()
}

export function historyForward() {
  if (closeLayer() || holdUnsaved(historyForward)) return
  if (canGoForward()) history.forward()
}

// The shell passes these in; importing the palette here would split it out
// of the startup chunk.
let mac = false
const backKeys = () => (mac ? "⌘[" : "Alt+Left")
const forwardKeys = () => (mac ? "⌘]" : "Alt+Right")

// For the apps and e-ink mode, where there is no browser toolbar.
// `backOnly` leaves Forward to its keys, where the bar has no room for it.
export function HistoryButtons(props: { size: IconButtonSize; backOnly?: boolean }) {
  addStyle()
  const icon = () => (props.size === "touch" ? 18 : 16)
  return (
    <div class="history-buttons" role="group" aria-label="History">
      <IconButton size={props.size} label="Back" title={`Back (${backKeys()})`} disabled={!canGoBack()} onClick={historyBack}><ArrowLeft size={icon()} aria-hidden="true" /></IconButton>
      <Show when={!props.backOnly}>
        <IconButton size={props.size} label="Forward" title={`Forward (${forwardKeys()})`} disabled={!canGoForward()} onClick={historyForward}><ArrowRight size={icon()} aria-hidden="true" /></IconButton>
      </Show>
    </div>
  )
}

// Starts numbering history entries and returns the shell's push. After a
// workspace switch Back stops at its first screen. `keys` binds the desktop
// app's keys and mouse buttons; a browser already does both. WebKitGTK gives
// the page no back or forward mouse button, so a GTK hook sends
// `aquamarine-history` (src-tauri/src/history_buttons.rs).
let bound = false
let watched: EventTarget | undefined
export function startHistory(isMac: boolean, keys: boolean, store: EventTarget & { accountId: string | null }) {
  mac = isMac
  watchHistory()
  if (store !== watched) {
    watched = store
    let account = store.accountId
    store.addEventListener("change", () => {
      if (store.accountId === account) return
      account = store.accountId
      restartHistory()
    })
  }
  if (keys && !bound) bindDesktopHistory()
  return pushRoute
}

function bindDesktopHistory() {
  bound = true
  document.addEventListener("keydown", (e) => {
    if (e.defaultPrevented || e.shiftKey || e.repeat) return
    const step = mac
      ? e.metaKey && !e.altKey && !e.ctrlKey ? { "[": -1, "]": 1 }[e.key] : undefined
      : e.altKey && !e.ctrlKey && !e.metaKey ? { ArrowLeft: -1, ArrowRight: 1 }[e.key] : undefined
    if (!step) return
    e.preventDefault()
    if (step < 0) historyBack()
    else historyForward()
  })
  addEventListener("aquamarine-history", (e) => {
    if ((e as CustomEvent<number>).detail < 0) historyBack()
    else historyForward()
  })
}
