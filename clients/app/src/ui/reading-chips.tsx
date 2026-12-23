import { createEffect, For, on } from "solid-js"

import { cn } from "~/lib/utils"

import "../styles/reading-chips.css"

export type ReadingChip<T extends string> = { id: T; label: string; title?: string | undefined }

// How the words in a composer will be read, as a radio group of chips: one
// tab stop, the arrow keys move and pick, Home and End go to the ends.
// Colours come from the `--uc-*` tokens in reading-chips.css.
export function ReadingChips<T extends string>(props: {
  readings: readonly ReadingChip<T>[]
  value: T | undefined
  onChange: (id: T) => void
  // Enter on a chip.
  onRun?: () => void
  label?: string
  class?: string
}) {
  let group!: HTMLDivElement
  // The chips can sit in a line that scrolls sideways. scrollIntoView would
  // also scroll the page to a box that starts below its end.
  createEffect(on(() => props.value, (id) => {
    const line = group.parentElement
    const chip = id && group.querySelector(`[data-reading="${id}"]`)?.getBoundingClientRect()
    if (!line || !chip) return
    const { left, right } = line.getBoundingClientRect()
    if (chip.left < left) line.scrollLeft += chip.left - left
    else if (chip.right > right) line.scrollLeft += chip.right - right
  }))
  const pick = (id: T, focus: boolean) => {
    props.onChange(id)
    if (focus) queueMicrotask(() => group.querySelector<HTMLElement>(`[data-reading="${id}"]`)?.focus())
  }
  function keydown(e: KeyboardEvent) {
    if (e.key === "Enter" && props.onRun) { e.preventDefault(); props.onRun(); return }
    const list = props.readings
    const at = list.findIndex((r) => r.id === props.value)
    const next = { ArrowRight: at + 1, ArrowDown: at + 1, ArrowLeft: at - 1, ArrowUp: at - 1, Home: 0, End: list.length - 1 }[e.key]
    if (next === undefined || !list.length || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    pick(list[(next + list.length) % list.length].id, true)
  }
  return (
    <div ref={group} role="radiogroup" aria-label={props.label ?? "Read as"} class={cn("reading-chips", props.class)} onKeyDown={keydown}>
      <For each={props.readings}>{(r, i) => (
        <button type="button" role="radio" class="chip reading-chip" data-size="md" data-reading={r.id} title={r.title}
          aria-checked={props.value === r.id}
          tabIndex={props.value === r.id || (i() === 0 && !props.readings.some((x) => x.id === props.value)) ? 0 : -1}
          onClick={() => pick(r.id, false)}>{r.label}</button>
      )}</For>
    </div>
  )
}
