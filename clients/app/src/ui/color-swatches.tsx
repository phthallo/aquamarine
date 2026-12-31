import { For } from "solid-js"
import "../styles/later/tag_menu.css"

type ColorSwatchesProps = {
  colors: readonly string[]
  value: string
  onChange: (color: string) => void
  // The colour to draw for a name; without it the c-<name> class sets --c.
  fill?: (color: string) => string
  id?: string | undefined
  label?: string | undefined
  labelledBy?: string | undefined
}

// A row of colour dots that behaves as a radio group: arrow keys move the
// choice and the focus together.
const ColorSwatches = (props: ColorSwatchesProps) => {
  const name = (c: string) => c[0].toUpperCase() + c.slice(1)
  const current = () => Math.max(0, props.colors.indexOf(props.value))
  // The buttons fire no change event of their own, and an editor's unsaved
  // changes check listens for one.
  const pick = (color: string, from: EventTarget | null) => {
    props.onChange(color)
    from?.dispatchEvent(new Event("change", { bubbles: true }))
  }
  function keydown(e: KeyboardEvent) {
    const by = e.key === "ArrowRight" || e.key === "ArrowDown" ? 1 : e.key === "ArrowLeft" || e.key === "ArrowUp" ? -1 : 0
    if (!by) return
    e.preventDefault()
    const next = (current() + by + props.colors.length) % props.colors.length
    pick(props.colors[next], e.currentTarget)
    ;((e.currentTarget as HTMLElement).parentElement!.children[next] as HTMLElement).focus()
  }
  return (
    <div class="color-pick" id={props.id} role="radiogroup" aria-label={props.label} aria-labelledby={props.labelledBy}>
      <For each={props.colors}>{(c, i) => (
        <button
          type="button"
          role="radio"
          class={props.fill ? undefined : `c-${c}`}
          style={props.fill ? { "--c": props.fill(c) } : undefined}
          aria-checked={props.value === c}
          aria-label={name(c)}
          title={name(c)}
          tabIndex={i() === current() ? 0 : -1}
          onClick={(e) => pick(c, e.currentTarget)}
          onKeyDown={keydown}
        />
      )}</For>
    </div>
  )
}

export { ColorSwatches }
export type { ColorSwatchesProps }
