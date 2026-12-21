import { Show, type JSX } from "solid-js"

import { cn } from "~/lib/utils"
import { RecordRow } from "~/ui/record-row"

import "../styles/receipt-row.css"

// One receipt, on RecordRow: the writer's dot, the writer's name and what
// was done with the record it names, a source line under it, the time, and
// at most one button at the end. The verb opens the receipt; the record's
// name opens the record. Colours and spacing come from the `--uc-*` tokens
// in receipt-row.css.
export type ReceiptRowProps = {
  time: string
  // The writer's hue, beside its name: a CSS colour.
  hue: string
  writer: string
  verb: string
  // The record's name, a link when it can still be opened.
  record?: { name: string; open?: (() => void) | undefined } | null
  source?: string
  // Undo, where it can work.
  action?: JSX.Element
  selected?: boolean | undefined
  onSelect?: (() => void) | undefined
  class?: string
  ref?: (el: HTMLElement) => void
}

export function ReceiptRow(props: ReceiptRowProps) {
  const label = () => `${props.writer}: ${props.verb}${props.record ? ` ${props.record.name}` : ""}, ${props.time}`
  return (
    <li ref={props.ref} class="uc-receipt-item" aria-current={props.selected ? "true" : undefined}>
      <RecordRow
        class={cn("uc-receipt", props.class)}
        glyph={<span class="uc-dot" style={{ background: props.hue }} aria-hidden="true" />}
        when={props.time}
        title={
          <>
            <span class="name">
              <b class="uc-writer">{props.writer}</b>{" "}
              <Show when={props.onSelect} fallback={props.verb}>
                <button type="button" class="uc-open" aria-label={label()} onClick={() => props.onSelect?.()}>{props.verb}</button>
              </Show>
              <Show when={props.record}>{(r) => (
                <>
                  {" "}
                  <Show when={r().open} fallback={<span class="uc-record">{r().name}</span>}>
                    <a class="uc-record" href="#" onClick={(e) => { e.preventDefault(); r().open?.() }}>{r().name}</a>
                  </Show>
                </>
              )}</Show>
            </span>
            <Show when={props.source}><span class="snippet">{props.source}</span></Show>
          </>
        }
      >
        <Show when={props.action}><span class="uc-act">{props.action}</span></Show>
      </RecordRow>
    </li>
  )
}
