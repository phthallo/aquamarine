// The write box's microphone: its button, the line that says what it is doing,
// and the quieter ink on words that may still change.
import { createEffect, createMemo, on, onCleanup, onMount, Show } from "solid-js"
import { Mic, MicOff, Pause } from "lucide-solid"

import { Button } from "~/ui/button"
import { COARSE } from "~/ui/responsive"
import { einkOn } from "../eink"
import { createSpeech, type Speech } from "../speech"
import "../styles/voice.css"

interface Box {
  account: string
  input: HTMLTextAreaElement
  text: string
  write: (text: string) => void
  // Called once new words are in the box and its caret is in place.
  changed: () => void
  // Which text the box holds. Another one ends the session.
  holds: unknown
}

// How long after listening starts the page may take to get the focus back from
// the browser's question about the microphone.
const FOCUS_BACK = 500

function createVoice(box: Box): Speech {
  const el = box.input
  // Setting a field's value moves its caret to the end, and Safari may focus a
  // field whose caret is set. So while the field has no focus, its caret is
  // kept here.
  let kept: number | undefined
  const caret = () => Math.min(kept ?? el.selectionEnd, box.text.length)
  const focused = () => { kept = undefined }
  el.addEventListener("focus", focused)
  onCleanup(() => el.removeEventListener("focus", focused))
  const speech = createSpeech({
    account: () => box.account,
    text: () => box.text,
    // Asked before the first words. A selection would grow to hold them, and
    // the next key would then replace them.
    caret: () => {
      if (document.activeElement === el) el.setSelectionRange(el.selectionEnd, el.selectionEnd)
      return caret()
    },
    write: (text, to) => {
      const [start, end] = [el.selectionStart, caret()]
      const added = text.length - box.text.length
      const move = (at: number) => (at < to ? at : at + added)
      box.write(text)
      if (document.activeElement === el) el.setSelectionRange(move(start), move(end))
      else kept = move(end)
      if (move(end) === text.length) el.scrollTop = el.scrollHeight
      box.changed()
    }
  })
  // What was asked or said was the last person's.
  createEffect(on(() => box.account, () => { speech.leave(); speech.dismiss() }, { defer: true }))
  createEffect(on(() => box.holds, () => { kept = undefined; speech.leave(); speech.dismiss() }, { defer: true }))
  const left = () => {
    speech.leave()
    if (["paused", "silent"].includes(speech.state())) speech.dismiss()
  }
  createEffect(() => {
    if (speech.state() !== "listening") return
    const timer = setTimeout(() => {
      if (!document.hasFocus() || document.activeElement instanceof HTMLIFrameElement) left()
    }, FOCUS_BACK)
    onCleanup(() => clearTimeout(timer))
  })
  const shown = createMemo(() => speech.state() !== "idle")
  createEffect(() => {
    if (!shown()) return
    const outside = (e: Event) => { if (!el.form?.contains(e.target as Node)) left() }
    const hidden = () => { if (document.hidden) left() }
    // The only event for a click in an extension's frame or another window.
    // The browser's question about the microphone can cause it too, so while
    // starting it is left to the check below.
    const blurred = () => { if (speech.state() !== "starting") left() }
    document.addEventListener("focusin", outside)
    document.addEventListener("click", outside, true)
    document.addEventListener("visibilitychange", hidden)
    window.addEventListener("blur", blurred)
    onCleanup(() => {
      document.removeEventListener("focusin", outside)
      document.removeEventListener("click", outside, true)
      document.removeEventListener("visibilitychange", hidden)
      window.removeEventListener("blur", blurred)
    })
  })
  onCleanup(speech.leave)
  return speech
}

// Placed just before Send. The line is drawn above the box's text by its
// styles; here it follows Speak, so its buttons are the next Tab stops.
export function Voice(props: Box & { ref: (speech: Speech) => void }) {
  let button: HTMLButtonElement | undefined
  const speech = createVoice(props)
  props.ref(speech)
  const listening = () => ["starting", "listening"].includes(speech.state())
  // Enter in the text sends, so a mouse or keyboard goes back there. On a
  // touch screen that would open the keyboard.
  const press = (act: () => void) => {
    act()
    if (matchMedia(COARSE).matches) button?.focus()
    else props.input.focus()
  }
  const choice = (label: string, act: () => void, quiet = false) => (
    <Button type="button" size="sm" variant={quiet ? "ghost" : "secondary"} class={quiet ? undefined : "voice-do"} onClick={() => press(act)}>{label}</Button>
  )
  const icon = () => {
    const state = speech.state()
    if (state === "refused" || state === "no-service") return <MicOff size={16} aria-hidden="true" />
    if (state === "paused" || state === "stopping") return <Pause size={16} fill="currentColor" aria-hidden="true" />
    return <Mic size={16} aria-hidden="true" />
  }
  return (
    <>
      <Show when={speech.available()}>
        <button ref={button} type="button" class="composer-send voice-speak" disabled={!props.account} data-on={listening() ? "" : undefined}
          aria-label={listening() ? "Pause" : "Speak"} title={listening() ? "Pause" : "Speak"} onClick={() => press(speech.toggle)}>
          <Show when={listening()} fallback={<Mic size={16} aria-hidden="true" />}><Pause size={16} fill="currentColor" aria-hidden="true" /></Show>
        </button>
      </Show>
      {/* Always present, because a screen reader reads only changes to an element it knows. */}
      <span class="sr-only" role="status">{speech.line()}</span>
      <Show when={speech.line()}>
        <div class="voice-line">
          <span class="voice-icon">{icon()}</span>
          <span class="voice-state" aria-hidden="true">{speech.line()}{speech.progress()}</span>
          <Show when={speech.state() === "consent"}>
            <span class="voice-choices">{choice("Not now", speech.dismiss, true)}{choice("Use voice", speech.agree)}</span>
          </Show>
          <Show when={["missing", "not-downloaded"].includes(speech.state())}>
            <span class="voice-choices">{choice("Not now", speech.dismiss, true)}{choice("Download", () => void speech.download())}</span>
          </Show>
          <Show when={speech.state() === "downloading" && speech.cancel}>{(cancel) => <span class="voice-choices">{choice("Cancel", cancel(), true)}</span>}</Show>
          <Show when={speech.state() === "refused"}>{choice("Try again", speech.toggle)}</Show>
        </div>
      </Show>
      <Show when={!einkOn() && speech.unsure()}>{(at) => <Unsure input={props.input} text={props.text} from={at().from} to={at().to} />}</Show>
    </>
  )
}

// A textarea can't colour part of its text, so while some words are unsure
// this copy is drawn exactly over it and the field's own text is transparent.
function Unsure(props: { input: HTMLTextAreaElement; text: string; from: number; to: number }) {
  let copy!: HTMLDivElement
  const place = () => {
    const { offsetLeft, offsetTop, clientWidth, clientHeight, scrollTop } = props.input
    const { padding, fontSize, lineHeight } = getComputedStyle(props.input)
    Object.assign(copy.style, { left: `${offsetLeft}px`, top: `${offsetTop}px`, width: `${clientWidth}px`, height: `${clientHeight}px`, padding, fontSize, lineHeight })
    copy.scrollTop = scrollTop
  }
  onMount(() => {
    const input = props.input
    const size = new ResizeObserver(place)
    size.observe(input)
    input.addEventListener("scroll", place)
    input.classList.add("voice-copied")
    onCleanup(() => {
      size.disconnect()
      input.removeEventListener("scroll", place)
      input.classList.remove("voice-copied")
    })
  })
  createEffect(on(() => props.text, place))
  return (
    <div ref={copy} class="voice-copy" aria-hidden="true">
      {props.text.slice(0, props.from)}<span>{props.text.slice(props.from, props.to)}</span>{props.text.slice(props.to)}
    </div>
  )
}
