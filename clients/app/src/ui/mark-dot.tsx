import { splitProps, type ComponentProps } from "solid-js"

import "../styles/mark-dot.css"

// The quiet mark beside a line of a note, and the tint of what it is about:
// changes other writers made (screens/note_marks.tsx) and the AI's proposals
// (screens/note_suggestions.tsx). `x` and `y` are the middle of the dot from
// the corner of the positioned element it is in.

// "change", made by another writer, is filled; "suggestion", one still
// waiting, is a hollow diamond. "proposal", the AI's, is a ring; "outdated",
// a record whose words changed since, is a half-filled one.
export type MarkKind = "change" | "suggestion" | "proposal" | "outdated"

export function MarkDot(props: {
  x: number
  y: number
  // From the middle of the button to the dot, where the button would pass
  // the pane's edge with the dot in its middle.
  shift?: number
  hue: string
  kind: MarkKind
  label: string
  open: boolean
} & Omit<ComponentProps<"button">, "style" | "type" | "class">) {
  const [own, rest] = splitProps(props, ["x", "y", "shift", "hue", "kind", "label", "open"])
  return (
    <button type="button" {...rest} class="mark-dot" data-kind={own.kind} aria-label={own.label} aria-haspopup="dialog" aria-expanded={own.open}
      style={{ left: `${own.x - (own.shift ?? 0)}px`, top: `${own.y}px`, "--mark-hue": own.hue, "--mark-shift": own.shift ? `${own.shift}px` : undefined }} />
  )
}

export interface TintBox { left: number; top: number; width: number; height: number }

// `strong` is for a few words, which a block's tint would leave unnoticed.
export const MarkTint = (props: { box: TintBox; hue: string; flash?: boolean; strong?: boolean }) => (
  <div class="mark-tint" classList={{ flash: props.flash }} data-strong={props.strong ? "" : undefined} aria-hidden="true"
    style={{ left: `${props.box.left}px`, top: `${props.box.top}px`, width: `${props.box.width}px`, height: `${props.box.height}px`, "--mark-hue": props.hue }} />
)
