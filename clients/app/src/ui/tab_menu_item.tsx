import { createSignal, onCleanup, type JSX } from "solid-js"

import type { MenuEntry } from "~/actions/action"
import { dragging, dropInto } from "~/dnd"
import { menuAt, offerMenu, ownMenu } from "~/menu_target"
import { DropdownMenuItem } from "~/ui/dropdown-menu"
import { useMenuDefer } from "~/ui/menu-defer"
import type { TabDrop } from "~/ui/tabs"

// A tab in a menu, with the clicks, the right-click menu and the drops it has
// in a row. The menu closes before anything opens. `row` stays on the page
// once it has.
export function TabMenuItem(props: {
  row: () => HTMLElement
  close: () => void
  onPick: () => void
  onNewTab?: (() => void) | undefined
  menu?: (() => MenuEntry[]) | undefined
  drop?: TabDrop | undefined
  label?: string | undefined
  current?: boolean | undefined
  disabled?: boolean | undefined
  children: JSX.Element
}) {
  const defer = useMenuDefer()
  let newTab = false
  let dropped = false
  const [closed, setClosed] = createSignal(false)
  const close = (run: () => void) => { setClosed(true); props.close(); defer(run) }
  const select = () => dropped || (newTab && props.onNewTab ? props.onNewTab : props.onPick)()
  const context = (e: MouseEvent, el: HTMLElement) => {
    const entries = () => props.menu!()
    e.preventDefault()
    e.stopPropagation()
    const { x: clientX, y: clientY } = menuAt(e, { kind: "own", entries, el })
    close(() => {
      const again = new MouseEvent("contextmenu", { bubbles: true, cancelable: true, clientX, clientY })
      offerMenu(again, { kind: "own", entries, el })
      props.row().dispatchEvent(again)
    })
  }
  const attach = (el: HTMLElement) => {
    const drop = props.drop
    if (drop) onCleanup(dropInto(el, { ...drop, drop: (p) => { props.close(); drop.drop(p) } }))
    // The menu item's onSelect gets no event, so the keys are read before it,
    // and a drop on the item, which is a pointer let go on it too.
    el.addEventListener("pointerup", (e) => { newTab = e.ctrlKey || e.metaKey; dropped = !!dragging() }, true)
    if (!props.menu) return
    ownMenu(el, () => props.menu!())
    el.addEventListener("contextmenu", (e) => context(e, el))
  }
  return (
    // A held item is also selected as the finger lifts, and a second `defer`
    // would run the first one before the menu has closed.
    <DropdownMenuItem ref={attach} aria-label={props.label} aria-current={props.current ? "page" : undefined} disabled={!!props.disabled} {...(closed() ? {} : { onSelect: select })}
      onMouseDown={(e: MouseEvent) => { if (e.button === 1 && props.onNewTab) e.preventDefault() }}
      onAuxClick={(e: MouseEvent) => { if (e.button === 1 && props.onNewTab) close(() => props.onNewTab!()) }}>
      {props.children}
    </DropdownMenuItem>
  )
}
