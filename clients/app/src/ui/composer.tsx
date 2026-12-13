import { children, createEffect, createSignal, Show, type JSX } from "solid-js"
import { ArrowUp, Mic } from "lucide-solid"

import { Button } from "~/ui/button"
import { fitText } from "~/lib/fit_text"
import { cn } from "~/lib/utils"

// A write box that grows with its text: Enter sends, Shift+Enter makes a
// new line. The box draws the border and focus state; the textarea has none.
// The trailing button is the row's only filled one: Send, or Talk while the
// box is empty and `onRecord` is set.
export function Composer(props: {
  placeholder: string
  label?: string
  onSend: (text: string) => void
  onRecord?: (() => void) | undefined
  // Icon buttons in a row under the box.
  tools?: JSX.Element
  // Files pasted or dropped into the box, or handed to `attach`, sent with
  // the words typed so far, which leave the box.
  onFiles?: ((files: File[], text: string) => void) | undefined
  attach?: (send: (files: File[]) => void) => void
  // The text and caret position after each edit or caret move.
  onChange?: (text: string, caret: number) => void
  ref?: (el: HTMLTextAreaElement) => void
  class?: string
}) {
  const [text, setText] = createSignal("")
  let input!: HTMLTextAreaElement
  const changed = () => props.onChange?.(input.value, input.selectionStart ?? input.value.length)
  createEffect(() => { text(); fitText(input) })
  const empty = () => !text().trim()
  const tools = children(() => props.tools)
  function send() {
    const value = text()
    if (!value.trim()) return
    setText("")
    props.onChange?.("", 0)
    props.onSend(value)
    input.focus()
  }
  function sendFiles(files: File[]) {
    if (!files.length || !props.onFiles) return
    const value = text().trim()
    setText("")
    props.onChange?.("", 0)
    props.onFiles(files, value)
    input.focus()
  }
  props.attach?.(sendFiles)
  const dragsFiles = (e: DragEvent) => !!props.onFiles && !!e.dataTransfer?.types.includes("Files")
  return (
    <form class={cn("composer", props.class)} onSubmit={(e) => { e.preventDefault(); send() }}>
      <div class="composer-box"
        onDragOver={(e) => { if (dragsFiles(e)) e.preventDefault() }}
        onDrop={(e) => { if (!dragsFiles(e)) return; e.preventDefault(); sendFiles([...e.dataTransfer!.files]) }}>
        <textarea
          ref={(el) => { input = el; props.ref?.(el) }}
          rows={1}
          value={text()}
          placeholder={props.placeholder}
          aria-label={props.label ?? props.placeholder}
          onInput={(e) => { setText(e.currentTarget.value); changed() }}
          onKeyUp={(e) => { if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") changed() }}
          onClick={changed}
          onPaste={(e) => {
            const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"))
            if (!images.length || !props.onFiles) return
            e.preventDefault()
            sendFiles(images)
          }}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.isComposing) { e.preventDefault(); send() } }}
        />
        <Show when={props.onRecord && empty() ? props.onRecord : undefined} fallback={
          <Button type="submit" class="composer-action" disabled={empty()}><ArrowUp aria-hidden="true" />Send</Button>
        }>{(record) => (
          <Button type="button" class="composer-action" onClick={() => record()()}><Mic aria-hidden="true" />Talk</Button>
        )}</Show>
      </div>
      <Show when={tools.toArray().length}>
        <div class="composer-tools">{tools()}</div>
      </Show>
    </form>
  )
}
