import { Show } from "solid-js"

import { cn } from "~/lib/utils"
import { Button } from "~/ui/button"

import "../styles/draft-card.css"

// A note the AI made and saved as a draft: "Draft", its title, the start
// of its text, and Keep (the one filled button) beside Discard. Under an
// AI answer the title opens the note; on the note itself `bare` drops the
// border and the preview, since the note is on screen.
export type DraftCardProps = {
  title: string
  // The first lines of the text, plain.
  preview?: string | undefined
  onOpen?: (() => void) | undefined
  onKeep: () => void
  onDiscard: () => void
  // The filled button's words, "Keep" when left out.
  keepLabel?: string | undefined
  disabled?: boolean | undefined
  bare?: boolean
  class?: string
}

export function DraftCard(props: DraftCardProps) {
  const title = () => props.title || "Untitled"
  return (
    <div class={cn("uc-draft", props.bare && "uc-draft-bare", props.class)} role="group" aria-label={`Draft: ${title()}`}>
      <div class="uc-draft-text">
        <p class="uc-draft-head">
          <span class="uc-draft-label">Draft</span>
          <Show when={!props.bare}>
            <Show when={props.onOpen} fallback={<span class="uc-draft-title">{title()}</span>}>
              <button type="button" class="uc-draft-title uc-draft-open" onClick={() => props.onOpen?.()}>{title()}</button>
            </Show>
          </Show>
        </p>
        <Show when={!props.bare && props.preview}>
          {(line) => <p class="uc-draft-preview">{line()}</p>}
        </Show>
      </div>
      <div class="uc-draft-actions">
        <Button size="sm" disabled={props.disabled} onClick={() => props.onKeep()}>{props.keepLabel ?? "Keep"}</Button>
        <Button size="sm" variant="outline" disabled={props.disabled} onClick={() => props.onDiscard()}>Discard</Button>
      </div>
    </div>
  )
}
