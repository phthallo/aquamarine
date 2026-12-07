import { createEffect, createSignal } from "solid-js"
import { ArrowUp } from "lucide-solid"

import { Button } from "~/ui/button"
import { fitText } from "~/lib/fit_text"
import { cn } from "~/lib/utils"

// A write box that grows with its text: Enter sends, Shift+Enter makes a
// new line. The box draws the border and focus state; the textarea has none.
export function Composer(props: {
  placeholder: string
  label?: string
  onSend: (text: string) => void
  // The text and caret position after each edit or caret move.
  onChange?: (text: string, caret: number) => void
  ref?: (el: HTMLTextAreaElement) => void
  class?: string
}) {
  const [text, setText] = createSignal("")
  let input!: HTMLTextAreaElement
  const changed = () => props.onChange?.(input.value, input.selectionStart ?? input.value.length)
  createEffect(() => { text(); fitText(input) })
  function send() {
    const value = text()
    if (!value.trim()) return
    setText("")
    props.onChange?.("", 0)
    props.onSend(value)
    input.focus()
  }
  return (
    <form class={cn("composer", props.class)} onSubmit={(e) => { e.preventDefault(); send() }}>
      <textarea
        ref={(el) => { input = el; props.ref?.(el) }}
        rows={1}
        value={text()}
        placeholder={props.placeholder}
        aria-label={props.label ?? props.placeholder}
        onInput={(e) => { setText(e.currentTarget.value); changed() }}
        onKeyUp={(e) => { if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") changed() }}
        onClick={changed}
        onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send() } }}
      />
      <Button type="submit" size="icon" class="size-8 shrink-0 rounded-full" aria-label="Send" disabled={!text().trim()}><ArrowUp /></Button>
    </form>
  )
}
