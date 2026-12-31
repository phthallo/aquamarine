import { For, Show, createComputed, createEffect, createMemo, createUniqueId, on } from "solid-js"
import { ChevronDown, ChevronUp, X } from "lucide-solid"

import { nextTask } from "~/next_task"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"
import { OverflowMenu } from "~/ui/overflow-menu"
import { focusAfterRemove } from "~/ui/repeat_rows"
import { atMost, useTileSize } from "~/ui/responsive"
import "./field-rows.css"

export interface FieldRow {
  // Stays when the field moves or gets another type.
  key: string
  id: string
  // The saved name, and the text in its box.
  name: string
  text: string
  type: string
  // The first field, which stays where it is and what it is.
  fixed?: boolean
  error?: string | undefined
  // What the last change of its type did, with Undo.
  lost?: { text: string; undo: () => void } | undefined
}

type FieldRowsProps = {
  rows: FieldRow[]
  types: { value: string; label: string }[]
  // Why nothing but a name can be changed now.
  off?: string | undefined
  onText: (key: string, text: string) => void
  // The box was left, or Enter pressed in it.
  onLeave: (key: string) => void
  onEscape: (key: string) => void
  // Each answers whether the change was made.
  onType: (key: string, type: string) => Promise<boolean>
  onMove: (key: string, by: 1 | -1) => Promise<boolean>
  onRemove: (key: string) => Promise<boolean>
  // Gets the focus when no row is left to have it.
  after: () => HTMLElement | null | undefined
}

// Whether what had the focus is gone. The app then gives it to the screen's
// heading (focus_return.ts).
export const adrift = () => !document.activeElement || document.activeElement === document.body || document.activeElement.matches("h1")

// The fields of a collection, one a row: a name, a type, and buttons that move
// and remove it, drawn as the rows of an extension's form (text-rows.tsx).
const FieldRows = (props: FieldRowsProps) => {
  let list!: HTMLDivElement
  const size = useTileSize(() => list)
  const narrow = () => atMost(size(), "compact")
  const keys = createMemo(() => props.rows.map((row) => row.key), [], { equals: (a, b) => a.join() === b.join() })
  const rowOf = (key: string) => [...list.querySelectorAll<HTMLElement>("[data-field]")].find((el) => el.dataset.field === key)
  // A name that is typed while another device moves its row goes on: a row that
  // moves in the page drops the focus, which isn't leaving the box.
  let typing: { box: HTMLInputElement; from: number | null; to: number | null } | undefined
  createComputed(on(keys, () => {
    const box = document.activeElement
    typing = box instanceof HTMLInputElement && list?.contains(box) ? { box, from: box.selectionStart, to: box.selectionEnd } : undefined
  }))
  createEffect(on(keys, () => {
    const was = typing
    typing = undefined
    if (!was?.box.isConnected || document.activeElement === was.box) return
    was.box.focus({ preventScroll: true })
    was.box.setSelectionRange(was.from, was.to)
  }))
  // Moves the focus once the page has settled, unless it went on from the row
  // of the button pressed by then.
  const settle = (key: string, focus: () => void) => nextTask(() => {
    if (list.isConnected && (adrift() || rowOf(key)?.contains(document.activeElement))) focus()
  })
  async function move(key: string, by: 1 | -1) {
    if (!(await props.onMove(key, by))) return
    const button = (which: string) => rowOf(key)?.querySelector<HTMLButtonElement>(which)
    settle(key, () => {
      const same = button(`[data-do="${by < 0 ? "up" : "down"}"]`)
      ;(button(".overflow-more") ?? (same?.disabled ? button(`[data-do="${by < 0 ? "down" : "up"}"]`) : same))?.focus()
    })
  }
  async function remove(key: string) {
    const at = props.rows.filter((row) => !row.fixed).findIndex((row) => row.key === key)
    if (!(await props.onRemove(key))) return
    settle(key, () => {
      const left = [...list.querySelectorAll<HTMLElement>('[data-do="remove"], .overflow-more')]
      focusAfterRemove(left, Math.min(at, left.length - 1), props.after())
    })
  }
  return (
    <div class="field-rows" role="group" aria-label="Fields" ref={list}>
      <For each={keys()}>{(key) => {
        const row = createMemo<FieldRow>((before) => props.rows.find((r) => r.key === key) ?? before!)
        const at = () => props.rows.findIndex((r) => r.key === key)
        const actions = () => [
          { label: "Move up", icon: ChevronUp, do: "up", disabled: !!props.off || at() <= 1, run: () => void move(key, -1) },
          { label: "Move down", icon: ChevronDown, do: "down", disabled: !!props.off || at() === props.rows.length - 1, run: () => void move(key, 1) },
          { label: "Remove", icon: X, do: "remove", disabled: !!props.off, run: () => void remove(key) }
        ]
        const errorId = createUniqueId()
        return (
          <div class="ext-repeat field-row" data-field={key} data-id={row().id}>
            <input
              type="text"
              dir="auto"
              autocomplete="off"
              aria-label={row().name}
              aria-invalid={row().error ? true : undefined}
              aria-describedby={row().error ? errorId : undefined}
              value={row().text}
              onInput={(e) => props.onText(key, e.currentTarget.value)}
              onFocusOut={() => { if (!typing) props.onLeave(key) }}
              onKeyDown={(e) => {
                if (e.isComposing) return
                if (e.key === "Enter") props.onLeave(key)
                else if (e.key === "Escape" && row().text !== row().name) props.onEscape(key)
                else return
                e.preventDefault()
                e.stopPropagation()
              }}
            />
            <Show when={!row().fixed} fallback={<><span class="field-type">{props.types.find((t) => t.value === row().type)?.label}</span><div class="field-actions" /></>}>
              <select
                class="field-type"
                aria-label={`Type of ${row().name}`}
                disabled={!!props.off}
                title={props.off}
                onChange={(e) => {
                  const select = e.currentTarget
                  void props.onType(key, select.value).then(() => { select.value = row().type })
                }}
              >
                <For each={props.types}>{(t) => <option value={t.value} selected={t.value === row().type}>{t.label}</option>}</For>
              </select>
              <div class="field-actions">
                <Show when={narrow()} fallback={
                  <For each={["up", "down", "remove"]}>{(which) => {
                    const action = () => actions().find((a) => a.do === which)!
                    const Icon = action().icon
                    return <IconButton data-do={which} label={`${action().label}: ${row().name}`} title={props.off ?? action().label} disabled={action().disabled} onClick={() => action().run()}><Icon size={16} aria-hidden="true" /></IconButton>
                  }}</For>
                }>
                  <OverflowMenu label={`Actions for ${row().name}`} actions={actions().map((a) => ({ label: a.label, icon: a.icon, disabled: a.disabled, run: a.run, collapse: "full" }))} />
                </Show>
              </div>
            </Show>
            <Show when={row().error}><p class="field-note error" id={errorId} role="alert">{row().error}</p></Show>
            <Show when={row().lost}>{(lost) => (
              <p class="field-note">
                <span>{lost().text}</span>
                <Button size="sm" variant="outline" disabled={!!props.off} title={props.off} onClick={() => lost().undo()}>Undo</Button>
              </p>
            )}</Show>
          </div>
        )
      }}</For>
    </div>
  )
}

export { FieldRows }
