import { For, type JSX } from "solid-js"

import { cn } from "~/lib/utils"

// [value, content, name, tooltip]: give a name when the content is an icon.
type SegmentOption<T extends string> = readonly [T, JSX.Element, (string | undefined)?, string?]

type SegmentedProps<T extends string> = {
  id?: string | undefined
  label?: string | undefined
  labelledBy?: string | undefined
  title?: string | undefined
  options: readonly SegmentOption<T>[]
  value: T | undefined
  onChange: (value: T) => void
  disabled?: boolean
  // For a toolbar: round icon buttons of its size. Each option needs a name.
  icons?: boolean | undefined
  class?: string
}

const Segmented = <T extends string>(props: SegmentedProps<T>) => (
  <div id={props.id} class={cn(props.icons ? "icon-group" : "segment", props.class)} role="group" aria-label={props.label} aria-labelledby={props.labelledBy} title={props.title}>
    <For each={props.options}>{([value, content, name, tooltip]) => (
      <button
        type="button"
        class={props.icons ? "icon-btn" : undefined}
        data-size={props.icons ? "sm" : undefined}
        aria-pressed={props.value === value}
        aria-label={name}
        title={tooltip ?? name}
        disabled={props.disabled}
        onClick={() => { if (props.value !== value) props.onChange(value) }}
      >
        {content}
      </button>
    )}</For>
  </div>
)

export { Segmented }
export type { SegmentedProps, SegmentOption }
