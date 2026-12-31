import { Index, Show } from "solid-js"
import { Plus, X } from "lucide-solid"

import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"
import { focusAddedRow, focusAfterRemove } from "~/ui/repeat_rows"
import "../styles/later/extension.css"

type TextRowsProps = {
  id: string
  // Of the whole list, and of one field, its remove button and the button
  // that adds one.
  label: string
  itemLabel: string
  removeLabel: string
  addLabel: string
  values: string[]
  max: number
  maxLength: number
  onChange: (values: string[]) => void
}

// A list of short texts, one a row, drawn as the rows of an extension's form
// (`ui.repeatRow`).
const TextRows = (props: TextRowsProps) => {
  let list!: HTMLDivElement
  let add: HTMLButtonElement | undefined
  const change = (values: string[]) => {
    props.onChange(values)
    // A button fires no change event of its own, and an editor's unsaved
    // changes check listens for one.
    list.dispatchEvent(new Event("change", { bubbles: true }))
  }
  return (
    <div class="field" role="group" aria-labelledby={props.id} ref={list}>
      <span class="label" id={props.id}>{props.label}</span>
      <Index each={props.values}>{(value, i) => (
        <div class="ext-repeat">
          <input
            type="text"
            aria-label={props.itemLabel}
            maxlength={props.maxLength}
            value={value()}
            onInput={(e) => props.onChange(props.values.map((v, at) => (at === i ? e.currentTarget.value : v)))}
          />
          <IconButton
            label={props.removeLabel}
            onClick={() => {
              change(props.values.filter((_, at) => at !== i))
              focusAfterRemove([...list.querySelectorAll<HTMLElement>(".ext-repeat > button")], i, add)
            }}
          >
            <X size={16} />
          </IconButton>
        </div>
      )}</Index>
      <Show when={props.values.length < props.max}>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            ref={add}
            onClick={() => {
              change([...props.values, ""])
              focusAddedRow([...list.querySelectorAll<HTMLElement>(".ext-repeat")].at(-1)!)
            }}
          >
            <Plus size={16} />{props.addLabel}
          </Button>
        </div>
      </Show>
    </div>
  )
}

export { TextRows }
