import { children, createEffect, createSignal, Show, type JSX, type Signal } from "solid-js"
import { ArrowUp } from "lucide-solid"

import { fitText } from "~/lib/fit_text"
import { cn } from "~/lib/utils"
import { COARSE } from "~/ui/responsive"
import { entryPoint } from "../entry_point"
import type { Speech } from "../speech"
import { voiceOn } from "../voice_on"

// Text from outside the app's own boxes, such as Android's share sheet, for
// the composer the shell opens. It is put in the box, not sent.
export const { set: setComposeEntry, send: compose } = entryPoint<string>()

// Whether a write box already has the text, on lines of its own.
export const holdsText = (box: HTMLTextAreaElement, text: string) => `\n${box.value.trim()}\n`.includes(`\n${text}\n`)

// Puts text in a write box without sending it, after any draft there.
export function addText(box: HTMLTextAreaElement, text: string) {
  if (!holdsText(box, text)) box.value = box.value.trim() ? `${box.value}\n${text}` : text
  box.dispatchEvent(new Event("input", { bubbles: true }))
  box.focus()
}

// A write box that grows with its text: Enter sends, Shift+Enter makes a
// new line. One box holds everything: the tools at its start, the text, and
// a round Send at its end, filled only while there is text to send.
export function Composer(props: {
  placeholder: string
  label?: string
  // Holds the text for the caller, so it outlasts the box.
  text?: Signal<string> | undefined
  // A send that resolves false puts the text back, before anything typed
  // meanwhile.
  onSend: (text: string) => void | Promise<boolean>
  // Offers a microphone before Send where the browser can turn speech into
  // text. Holds the account whose answer about the browser's service counts.
  voice?: string
  onEscape?: (() => void) | undefined
  // Sending now queues behind work already running.
  busy?: boolean | undefined
  // Icon buttons at the start of the box, such as an attach menu.
  tools?: JSX.Element
  // Quiet extras just before Send, such as what a question is sent with.
  end?: JSX.Element
  // A line above the box, such as the question being answered.
  context?: JSX.Element
  // How the box's words will be read. It follows the box in the Tab order,
  // wherever its styles place it.
  reading?: JSX.Element
  // Tab in the box, with `back` for Shift+Tab. Answers true when it used
  // the key, which then does not move focus.
  onTab?: ((back: boolean) => boolean) | undefined
  // Files pasted or dropped into the box, or handed to `attach`, sent with
  // the words typed so far, which leave the box.
  onFiles?: ((files: File[], text: string) => void) | undefined
  attach?: (send: (files: File[]) => void) => void
  // The text and caret position after each edit or caret move. Called with
  // "" just before a send empties the box.
  onChange?: (text: string, caret: number) => void
  ref?: ((el: HTMLTextAreaElement) => void) | undefined
  class?: string | undefined
}) {
  const own = createSignal("")
  const signal = () => props.text ?? own
  const text = () => signal()[0]()
  const setText = (value: string) => signal()[1](value)
  let input!: HTMLTextAreaElement
  const changed = () => props.onChange?.(input.value, input.selectionStart ?? input.value.length)
  createEffect(() => { text(); fitText(input) })
  const empty = () => !text().trim()
  const tools = children(() => props.tools)
  let speech: Speech | undefined
  // Not `lazy`, which would hide the whole screen while the file loads.
  const [voice, setVoice] = createSignal<typeof import("./voice")>()
  if (props.voice !== undefined && voiceOn()) import("./voice").then(setVoice).catch(() => {})
  let finishing = false
  // After spoken words: on a touch screen, focus would open the keyboard, and
  // the person may have gone to another field during the wait. Safari focuses
  // nothing on a click on Send.
  const keepsFocus = () => !matchMedia(COARSE).matches
    && (document.activeElement === document.body || !!input.form?.contains(document.activeElement))
  // The box empties at once, so a message typed while the last one is still
  // going out is sent too (the AI queues it).
  async function send() {
    // The words go back where they came from, even after the box has closed
    // or turned to another text.
    const [words, put] = signal()
    if (finishing) return
    const spoken = speech?.active() || speech?.state() === "paused"
    if (speech?.active()) {
      finishing = true
      await speech.finish()
      finishing = false
      // The box turned to another text, and a send would go there.
      if (signal()[1] !== put) return
    }
    const value = words()
    if (!value.trim()) return
    speech?.dismiss()
    props.onChange?.("", 0)
    put("")
    if (!spoken || keepsFocus()) input.focus()
    if ((await props.onSend(value)) === false) {
      const back = put((typed) => (typed.trim() ? `${value}\n${typed}` : value))
      props.onChange?.(back, back.length)
    }
  }
  function sendFiles(files: File[]) {
    if (!files.length || !props.onFiles) return
    speech?.leave()
    speech?.dismiss()
    const value = text().trim()
    props.onChange?.("", 0)
    setText("")
    props.onFiles(files, value)
    input.focus()
  }
  props.attach?.(sendFiles)
  const dragsFiles = (e: DragEvent) => !!props.onFiles && !!e.dataTransfer?.types.includes("Files")
  return (
    <form class={cn("composer", props.class)} onSubmit={(e) => { e.preventDefault(); void send() }}>
      <Show when={props.context}>{(context) => <div class="composer-context">{context()}</div>}</Show>
      {/* A press on the box's padding puts the caret in the text. */}
      <div class="composer-box"
        onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.focus() } }}
        onDragOver={(e) => { if (dragsFiles(e)) e.preventDefault() }}
        onDrop={(e) => { if (!dragsFiles(e)) return; e.preventDefault(); sendFiles([...e.dataTransfer!.files]) }}>
        <Show when={tools.toArray().length}>
          <div class="composer-tools">{tools()}</div>
        </Show>
        <textarea
          ref={(el) => { input = el; props.ref?.(el) }}
          rows={1}
          enterkeyhint="send"
          value={text()}
          placeholder={props.placeholder}
          aria-label={props.label ?? props.placeholder}
          aria-busy={props.busy ? "true" : undefined}
          onInput={(e) => { speech?.typed(text(), e.currentTarget.value); setText(e.currentTarget.value); changed() }}
          // New words would replace the text an input method is still writing.
          onCompositionStart={() => speech?.leave()}
          onKeyUp={(e) => { if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") changed() }}
          onClick={changed}
          onPaste={(e) => {
            const images = [...(e.clipboardData?.files ?? [])].filter((f) => f.type.startsWith("image/"))
            if (!images.length || !props.onFiles) return
            e.preventDefault()
            sendFiles(images)
          }}
          onKeyDown={(e) => {
            if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
              e.preventDefault()
              if (!e.repeat) void send()
            } else if (e.key === "Tab" && !e.altKey && !e.ctrlKey && !e.metaKey && !e.isComposing && props.onTab?.(e.shiftKey)) {
              e.preventDefault()
            } else if (e.key === "Escape" && e.isComposing) {
              e.stopPropagation()
            } else if (e.key === "Escape" && props.onEscape) {
              e.preventDefault()
              e.stopPropagation()
              props.onEscape()
            }
          }}
        />
        {props.end}
        <Show when={voice()} keyed>{({ Voice }) => <Voice ref={(s) => { speech = s }} input={input} text={text()} write={setText} changed={changed} holds={signal()} account={props.voice ?? ""} />}</Show>
        <button type="submit" class="composer-send" aria-label="Send" title="Send (Enter)" disabled={empty()}><ArrowUp size={18} aria-hidden="true" /></button>
      </div>
      {props.reading}
    </form>
  )
}
