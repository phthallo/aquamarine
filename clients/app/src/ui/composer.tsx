import { children, createEffect, createMemo, createSignal, ErrorBoundary, on, Show, Suspense, type JSX, type Signal } from "solid-js"
import { lazy } from "~/lazy"
import { ArrowUp } from "lucide-solid"

import { pastedFiles } from "~/attachments"
import { overLimit, type Piece } from "~/capture_kinds"
import { fitText } from "~/lib/fit_text"
import { cn } from "~/lib/utils"
import { COARSE } from "~/ui/responsive"
import type { Speech } from "../speech"
import type { LinkPiece } from "../tray_draft"
import { voiceOn } from "../voice_on"

const ComposerPieces = lazy(() => import("./composer_pieces"))
// Called when a file is about to be added, so that a part missing since a
// deploy is found while the box holds none. chunks.ts tells the person.
export const loadPieces = () => { ComposerPieces.preload().catch(() => {}) }

// Whether a write box already has the text, on lines of its own.
export const holdsText = (box: HTMLTextAreaElement, text: string) => `\n${box.value.trim()}\n`.includes(`\n${text}\n`)

// Puts text in a write box without sending it, after any draft there.
export function addText(box: HTMLTextAreaElement, text: string) {
  if (!holdsText(box, text)) box.value = box.value.trim() ? `${box.value}\n${text}` : text
  box.dispatchEvent(new Event("input", { bubbles: true }))
  box.focus()
}

// The draft typed in last and its caret, which a box that takes the draft over
// starts at: setting a field's value moves its caret to the end.
let typedLast = { text: "", at: 0 }

// The address a paste holds and nothing else, on a line with no words.
function pastedAddress(data: DataTransfer | null, box: HTMLTextAreaElement) {
  const url = data?.getData("text/plain").trim() ?? ""
  if (url.length > 2000 || !/^https?:\/\/\S+$/i.test(url) || !URL.canParse(url)) return null
  const line = box.value.slice(0, box.selectionStart).split("\n").at(-1)! + box.value.slice(box.selectionEnd).split("\n")[0]
  return line.trim() ? null : url
}

// A dropped folder is listed as a file, which can't be read.
function droppedFiles(data: DataTransfer) {
  const folders = new Set([...(data.items ?? [])].map((i) => i.webkitGetAsEntry?.()).filter((entry) => entry?.isDirectory).map((entry) => entry!.name))
  return [...data.files].filter((f) => !folders.has(f.name))
}

// A write box that grows with its text: Enter sends, Shift+Enter makes a
// new line. One box holds everything: the files to send with the text, the
// tools at its start, the text, and a round Send at its end, filled only
// while there is something to send.
export function Composer(props: {
  placeholder: string
  label?: string
  // The id of a line beside the box that a screen reader reads with it.
  describedby?: string | undefined
  // Holds the text for the caller, so it outlasts the box.
  text?: Signal<string> | undefined
  // A send that resolves false puts the text back, before anything typed
  // meanwhile.
  onSend: (text: string) => void | Promise<boolean>
  // Offers a microphone before Send where the browser can turn speech into
  // text. Names the person and workspace whose answer about the browser's
  // service counts.
  voice?: string
  onEscape?: (() => void) | undefined
  // Called as the person sends, before the last spoken words arrive and the
  // box empties.
  onStart?: (() => void) | undefined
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
  // The files waiting in a row at the top of the box, kept by the caller,
  // who takes the ones that go out when `onSend` runs. With one that can go,
  // the box sends without words too.
  pieces?: readonly Piece[] | undefined
  // Files pasted or dropped into the box.
  onAdd?: ((files: File[]) => void) | undefined
  // The web addresses waiting in the same row. `onLink` takes one that was
  // pasted on a line of its own; without it, or in a sentence, it stays text.
  links?: readonly LinkPiece[] | undefined
  onLink?: ((url: string) => void) | undefined
  // When the page at an address was saved before.
  savedOn?: ((url: string) => Promise<string | null>) | undefined
  onRemove?: ((id: string) => void) | undefined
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
  const changed = () => {
    const at = input.selectionStart ?? input.value.length
    typedLast = { text: input.value, at }
    props.onChange?.(input.value, at)
  }
  // The draft can have joined words that the box had, on a line of its own.
  const placeCaret = () => {
    const { value, selectionStart } = input, { text, at } = typedLast
    const from = value.length - text.length
    if (!text || document.activeElement !== input || selectionStart !== value.length || !`\n${value}`.endsWith(`\n${text}`)) return
    input.setSelectionRange(from + at, from + at)
  }
  createEffect(() => { text(); fitText(input) })
  createEffect(on(() => signal()[0], placeCaret, { defer: true }))
  const over = createMemo(() => overLimit(props.pieces ?? []))
  const waiting = () => (props.pieces?.length ?? 0) + (props.links?.length ?? 0)
  const empty = () => !text().trim() && !props.links?.length && !props.pieces?.some((p) => !over().has(p.id))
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
    props.onStart?.()
    const spoken = speech?.active() || speech?.state() === "paused"
    if (speech?.active()) {
      finishing = true
      await speech.finish()
      finishing = false
      // The box turned to another text, and a send would go there.
      if (signal()[1] !== put) return
    }
    const value = words()
    if (empty()) return
    speech?.dismiss()
    props.onChange?.("", 0)
    put("")
    if (!spoken || keepsFocus()) input.focus()
    if ((await props.onSend(value)) === false && value.trim()) {
      const back = put((typed) => (typed.trim() ? `${value}\n${typed}` : value))
      props.onChange?.(back, back.length)
    }
  }
  function add(files: File[]) {
    if (!files.length) return
    props.onAdd?.(files)
    input.focus()
  }
  const dragsFiles = (e: DragEvent) => !!props.onAdd && !!e.dataTransfer?.types.includes("Files")
  return (
    <form class={cn("composer", props.class)} onSubmit={(e) => { e.preventDefault(); void send() }}>
      <Show when={props.context}>{(context) => <div class="composer-context">{context()}</div>}</Show>
      {/* A press on the box's padding puts the caret in the text. */}
      <div class="composer-box" data-pieces={waiting() ? "" : undefined}
        onPointerDown={(e) => { if (e.target === e.currentTarget) { e.preventDefault(); input.focus() } }}
        onDragEnter={(e) => { if (dragsFiles(e)) loadPieces() }}
        onDragOver={(e) => { if (dragsFiles(e)) e.preventDefault() }}
        onDrop={(e) => { if (!dragsFiles(e)) return; e.preventDefault(); add(droppedFiles(e.dataTransfer!)) }}>
        <Show when={waiting()}>
          {/* Without the row's code, what it holds can still be sent. */}
          <ErrorBoundary fallback={<p class="muted">{waiting()} to send</p>}>
            <Suspense><ComposerPieces pieces={props.pieces ?? []} links={props.links ?? []} over={over()} savedOn={props.savedOn} onRemove={(id) => props.onRemove?.(id)} focusText={() => input.focus()} /></Suspense>
          </ErrorBoundary>
        </Show>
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
          aria-describedby={props.describedby}
          aria-busy={props.busy ? "true" : undefined}
          onInput={(e) => { speech?.typed(text(), e.currentTarget.value); setText(e.currentTarget.value); changed() }}
          // New words would replace the text an input method is still writing.
          onCompositionStart={() => speech?.leave()}
          onKeyUp={(e) => { if (e.key.startsWith("Arrow") || e.key === "Home" || e.key === "End") changed() }}
          onClick={changed}
          onFocus={placeCaret}
          onPaste={(e) => {
            const files = pastedFiles(e.clipboardData)
            if (files.length && props.onAdd) {
              e.preventDefault()
              return add(files)
            }
            const url = props.onLink && pastedAddress(e.clipboardData, e.currentTarget)
            if (!url) return
            e.preventDefault()
            props.onLink!(url)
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
        <button type="submit" class="composer-send" aria-label="Send" title="Send (Enter)" disabled={empty()}><ArrowUp size={16} aria-hidden="true" /></button>
      </div>
      {props.reading}
    </form>
  )
}
