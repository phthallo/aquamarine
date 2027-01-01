import { Show } from "solid-js"
import { ArrowLeft, ArrowRight } from "lucide-solid"
import { IconButton, type IconButtonSize } from "./icon-button"
import { canGoBack, canGoForward, pushRoute, restartHistory, watchHistory, type Layers } from "../history_nav"
import { inTauri } from "../platform"
import { confirm } from "../screens/confirm"

// Back and Forward, from these buttons, the desktop keys and mouse buttons,
// Android's Back (android.ts) and the browser's own Back (history_nav.ts).
// Loaded after the shell starts. A step first closes what is open on top, and
// asks before it drops an extension form's changes.

// Dialogs, sheets, menus and the drawer all close on Escape. Kobalte marks
// a layer that is animating closed with data-closed. An extension frame
// with a menu open carries data-open-layer (frame_host.ts). The header's search
// list, or a phone's search, lies over the screen.
const OPEN_LAYER = "dialog[open], [role=dialog], [role=alertdialog], [role=menu], [aria-expanded=true][aria-label='Open sidebar'], [data-open-layer], .head-search.open"
const openLayers = (under?: Element | null) => [...document.querySelectorAll(OPEN_LAYER)].filter((el) => !el.hasAttribute("data-closed") && !under?.contains(el)).length
// Returns whether something used the key.
const escape = (el: HTMLElement) => !el.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", code: "Escape", keyCode: 27, bubbles: true, cancelable: true }))

// Whether Escape closed a layer or something in it. A layer that ignores
// Escape does not hold the step.
export function closeLayer(): boolean {
  const target = document.activeElement instanceof HTMLElement ? document.activeElement : document.body
  // The phone's docked note tray leaves the page usable, so focus can be
  // outside it, or still in it with a dialog on top. The tray closes last.
  const tray = document.querySelector<HTMLElement>(".today-tray[data-open-layer]")
  const inTray = !!tray?.contains(target)
  const open = openLayers(tray)
  // The drawer first uses Escape to stop editing the sidebar.
  if (open && (escape(inTray ? document.body : target) || openLayers(tray) < open)) return true
  const search = document.querySelector<HTMLElement>(".head-search.open input")
  if (search && search !== target && escape(search)) return true
  if (!tray) return false
  // The write box first uses Escape to close an open answer.
  const field = inTray && target.matches("input, textarea") ? target : tray.querySelector("textarea") ?? tray
  return escape(field) || !tray.isConnected
}

const unsavedForm = () => [...document.querySelectorAll<HTMLElement>("[data-unsaved]")].find((el) => typeof el.checkVisibility !== "function" || el.checkVisibility())

// Whether a changed extension form holds the step while it asks, as its own
// Cancel does. `retry` runs after Discard.
export function holdUnsaved(retry: () => void): boolean {
  const unsaved = unsavedForm()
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

const layers: Layers = {
  open: () => openLayers() > 0 || !!unsavedForm(),
  close: (steps, go) => closeFor(steps, go)
}

// One step back closes one layer. Back held down and sent several entries
// away closes them all, each once the one above it has gone. One that asks
// first adds its question to the count, and holds the step.
function closeFor(steps: number, go: () => void, tries = 9) {
  const open = openLayers()
  if (closeLayer()) {
    if (steps > 1 && tries && openLayers() <= open) setTimeout(() => closeFor(steps, go, tries - 1), 50)
  } else if (!holdUnsaved(() => closeFor(steps, go))) go()
}

// The shell passes these in; importing the palette here would split it out
// of the startup chunk.
let mac = false
const backKeys = () => (mac ? "⌘[" : "Alt+Left")
const forwardKeys = () => (mac ? "⌘]" : "Alt+Right")

// `backOnly` leaves Forward to its keys, where the bar has no room for it.
export function HistoryButtons(props: { size: IconButtonSize; backOnly?: boolean }) {
  return (
    <div class="history-buttons" role="group" aria-label="History">
      <IconButton size={props.size} label="Back" title={`Back (${backKeys()})`} disabled={!canGoBack()} onClick={historyBack}><ArrowLeft size={16} aria-hidden="true" /></IconButton>
      <Show when={!props.backOnly}>
        <IconButton size={props.size} label="Forward" title={`Forward (${forwardKeys()})`} disabled={!canGoForward()} onClick={historyForward}><ArrowRight size={16} aria-hidden="true" /></IconButton>
      </Show>
    </div>
  )
}

export { hashChanged } from "../history_nav"

// Starts numbering history entries and returns the shell's push. After a
// workspace switch Back stops at its first screen. `keys` binds the desktop
// app's keys and mouse buttons; a browser already does both. WebKitGTK gives
// the page no back or forward mouse button, so a GTK hook sends
// `aquamarine-history` (src-tauri/src/history_buttons.rs).
let bound = false
let watched: EventTarget | undefined
export function startHistory(isMac: boolean, keys: boolean, store: EventTarget & { accountId: string | null }) {
  mac = isMac
  watchHistory(inTauri() ? undefined : layers)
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
