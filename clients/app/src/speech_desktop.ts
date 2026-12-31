// The Linux desktop app's speech recognition (src-tauri/src/speech), in the
// shape of the browser's SpeechRecognition that speech.ts uses. It has one
// language pack for all languages: the speech model.
import { Channel, invoke } from "@tauri-apps/api/core"
import { createSignal } from "solid-js"

interface Status {
  supported: boolean
  ready: boolean
  // Bytes on the disk, a broken download's too.
  size: number
  downloading: [done: number, total: number] | null
  failed: string | null
}
interface Words { isFinal: boolean; 0: { transcript: string } }
type Event = { event: "listening" } | { event: "paused" } | { event: "text"; data: string } | { event: "end"; data: string | null }

export const MODEL_SIZE = "142 MB"

const status = () => invoke<Status>("speech_status")

// How often a download's progress is read. It may have begun in the other
// window, and goes on when the box closes.
const LOOK_AGAIN = 500

const [percent, setPercent] = createSignal(0)
export { percent }
// Why the last download failed.
let failed: string | null = null
export const whyFailed = () => failed

let sessions = 0

export class DesktopSpeech {
  lang = ""
  continuous = true
  interimResults = false
  onstart: (() => void) | null = null
  onresult: ((e: { results: ArrayLike<Words> }) => void) | null = null
  onerror: ((e: { error: string }) => void) | null = null
  onaudioend: (() => void) | null = null
  onend: (() => void) | null = null
  private readonly id = ++sessions
  private started: Promise<unknown> = Promise.resolve()
  private heard: Words[] = []

  start() {
    const events = new Channel<Event>((e) => {
      if (e.event === "listening") return this.onstart?.()
      if (e.event === "paused") return this.onaudioend?.()
      if (e.event === "text") {
        this.heard.push({ isFinal: true, 0: { transcript: e.data } })
        return this.onresult?.({ results: this.heard })
      }
      this.ended(e.data)
    })
    this.started = invoke("speech_start", { id: this.id, language: this.lang, events }).catch((why) => this.ended(typeof why === "string" ? why : "stopped"))
  }

  // The words still to come arrive before the end does.
  stop() { this.finish(false) }
  abort() { this.finish(true) }

  // Not before the start has arrived, or the microphone would stay on.
  private finish(drop: boolean) {
    void this.started.then(() => invoke("speech_stop", { id: this.id, drop })).catch(() => {})
  }

  private ended(why: string | null) {
    if (why && why !== "left") this.onerror?.({ error: why })
    this.onend?.()
  }

  static async available() {
    const now = await status()
    return !now.supported ? "unavailable" as const : now.ready ? "available" as const : now.downloading ? "downloading" as const : "downloadable" as const
  }

  // Resolves when the model is there, or false when the download ended
  // without it.
  static async install() {
    setPercent(0)
    await invoke("speech_download")
    for (;;) {
      const now = await status()
      failed = now.failed
      if (!now.downloading) return now.ready
      const [done, total] = now.downloading
      setPercent(total ? Math.floor((done / total) * 100) : 0)
      await new Promise((resolve) => { setTimeout(resolve, LOOK_AGAIN) })
    }
  }

  static cancel() { void invoke("speech_cancel").catch(() => {}) }
}

// What the model takes on the disk, or none.
export async function modelSize() {
  const { supported, size } = await status()
  return supported && size ? `${Math.ceil(size / 2 ** 20)} MB` : undefined
}
export const removeModel = () => invoke("speech_remove")
