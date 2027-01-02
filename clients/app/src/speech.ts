// Speaking into the write box with the browser's own SpeechRecognition, or the
// Linux desktop app's (speech_desktop.ts). The page never gets the audio, only
// the words. The states match Speech.kt, the Android capture box.
import { createSignal } from "solid-js"
import { inTauri } from "./platform"
import { DesktopSpeech, MODEL_SIZE, percent, whyFailed } from "./speech_desktop"

type Pack = "available" | "downloadable" | "downloading" | "unavailable"
interface PackOptions { langs: string[]; processLocally: true }
interface Heard { readonly isFinal: boolean; readonly 0: { readonly transcript: string } }

// TypeScript's own DOM types have neither the constructor nor processLocally.
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  processLocally?: boolean
  onstart: (() => void) | null
  onresult: ((e: { results: ArrayLike<Heard> }) => void) | null
  onerror: ((e: { error: string }) => void) | null
  onaudioend?: (() => void) | null
  onend: (() => void) | null
  start(): void
  stop(): void
  abort(): void
}
interface RecognitionType {
  new (): Recognition
  readonly prototype: Recognition
  available?: (options: PackOptions) => Promise<Pack>
  install?: (options: PackOptions) => Promise<boolean>
}

interface Service { id: "google" | "apple"; name: string }
// Without a service, recognition runs on the device.
interface Way { lang: string; service?: Service; pack?: Pack }

export type SpeechState =
  | "idle" | "consent" | "missing" | "downloading" | "downloaded" | "not-downloaded"
  | "starting" | "listening" | "stopping"
  | "paused" | "silent" | "refused" | "stopped" | "offline" | "no-service"

// The write box, as speech needs it.
export interface SpeechBox {
  // Whose answers about the browser's service count here.
  account: () => string
  text: () => string
  // Where the words go.
  caret: () => number
  // Puts `text` in the box. What followed `to` in the old text now follows
  // the new words.
  write: (text: string, to: number) => void
}

// How long the last words may take after the microphone is stopped. The
// desktop app says when it has them, which takes an old computer a while.
const LAST_WORDS = 1000
const LAST_WORDS_DESKTOP = 60_000

// What only the desktop app tells apart.
const FAILURES: Record<string, string> = {
  "no-microphone": "No microphone found",
  busy: "Another app uses the microphone",
  memory: "Not enough free memory",
  damaged: "The speech model was damaged and deleted",
  "disk-full": "Not enough disk space"
}

const recognition = (): RecognitionType | undefined => {
  if (inTauri()) return DesktopSpeech
  const w = window as { SpeechRecognition?: RecognitionType; webkitSpeechRecognition?: RecognitionType }
  return w.SpeechRecognition ?? w.webkitSpeechRecognition
}

// The person's variant of the language, then the one most packs exist for:
// en-AU, then en-US.
function variants(lang: string) {
  const base = new Intl.Locale(lang).language
  return [...new Set([lang, `${base}-${new Intl.Locale(base).maximize().region}`])]
}

// Missing in Safari and Firefox.
const brands = () => (navigator as { userAgentData?: { brands: { brand: string }[] } }).userAgentData?.brands.map((b) => b.brand)

async function onDevice(): Promise<Way | undefined> {
  if (inTauri()) {
    const pack = await DesktopSpeech.available().catch(() => "unavailable" as const)
    return pack === "unavailable" ? undefined : { lang: navigator.language, pack }
  }
  const Type = recognition()
  // A browser that doesn't know processLocally ignores it and sends the audio
  // to its service.
  if (!Type?.available || !Type.install || !("processLocally" in Type.prototype)) return
  // Other browsers made from Chromium can have available() without the speech
  // service behind it, and then the call crashes the page.
  if (brands()?.every((b) => b !== "Google Chrome" && b !== "Microsoft Edge")) return
  const ways: Way[] = []
  for (const lang of variants(navigator.language)) {
    ways.push({ lang, pack: await Type.available({ langs: [lang], processLocally: true }).catch(() => "unavailable" as const) })
  }
  return ways.find((w) => w.pack === "available") ?? ways.find((w) => w.pack !== "unavailable")
}

// Only the browsers whose service has a name we know. Edge, Opera and
// Chromium also say "Chrome" in their user agent, but not in their brands.
export function voiceService(): Service | undefined {
  if (inTauri()) return
  if (brands()?.includes("Google Chrome")) return { id: "google", name: "Google" }
  if (navigator.vendor.startsWith("Apple")) return { id: "apple", name: "Apple" }
}

// Set once the person agreed to the service, on this device and in this
// workspace. `person` is `personKey` (suggest_setting.ts), or "" until it is
// known who is signed in.
const answerKey = (service: Service, person: string) => `aquamarine.voice.${service.id}.${person}`
// Settings can be open beside a write box, so its switch follows the answer.
const [answers, setAnswers] = createSignal(0)
export const agreedTo = (service: Service, person: string) => (answers(), !!person && localStorage.getItem(answerKey(service, person)) !== null)
export function saveAnswer(service: Service, person: string, agreed: boolean) {
  if (!person) return
  if (agreed) localStorage.setItem(answerKey(service, person), "agreed")
  else localStorage.removeItem(answerKey(service, person))
  setAnswers((n) => n + 1)
}
// "worked" once the service has returned words, or the browser version whose
// service refused, so that an update tries again. The same for every account.
const serviceKey = (service: Service) => `aquamarine.voice-service.${service.id}`

async function findWays(): Promise<Way[]> {
  if (!recognition() || (!inTauri() && window.isSecureContext === false)) return []
  const service = voiceService()
  const usable = service && localStorage.getItem(serviceKey(service)) !== navigator.userAgent
  return [await onDevice(), usable ? { lang: navigator.language, service } : undefined].filter((w) => w !== undefined)
}

// Downloads still running, by language. One outlasts the box it began in.
const downloads = new Map<string, Promise<boolean>>()

const languageName = (lang: string) => new Intl.DisplayNames(["en"], { type: "language" }).of(new Intl.Locale(lang).language)

export function createSpeech(box: SpeechBox) {
  // In order of preference.
  const [ways, setWays] = createSignal<Way[]>([])
  const [state, setState] = createSignal<SpeechState>("idle")
  // Where the words that may still change are in the box's text.
  const [unsure, setUnsure] = createSignal<{ from: number; to: number } | null>(null)
  // The desktop app's reason for the state, in place of its usual line.
  const [why, setWhy] = createSignal<string>()
  void findWays().then(setWays)

  let session: Recognition | null = null
  // The words heard in this session, which each result replaces.
  let said = { from: 0, text: "" }
  let timer: ReturnType<typeof setTimeout> | undefined
  let ended: (() => void)[] = []
  let attempts = 0
  // Speak was pressed while the desktop app's last words were on the way. They
  // can take seconds, and a new session would drop them.
  let again = false

  const active = () => ["starting", "listening", "stopping"].includes(state())
  const running = () => downloads.get(ways()[0]?.lang ?? "")

  function begin() {
    const way = ways()[0]
    if (!way || !box.account()) return
    said = { from: 0, text: "" }
    setWhy()
    if (!way.service) return void beginOnDevice()
    if (!agreedTo(way.service, box.account())) return setState("consent")
    if (!navigator.onLine) return setState("offline")
    listen(way)
  }

  // Asks about the pack each time, because it can be downloaded or removed
  // while the box is open.
  async function beginOnDevice() {
    const download = running()
    if (download) return follow(download)
    const attempt = ++attempts
    setState("starting")
    const way = await onDevice()
    if (attempt !== attempts || state() !== "starting") return
    setWays((all) => [way, ...all.filter((w) => w.service)].filter((w) => w !== undefined))
    if (way?.pack === "available") return listen(way)
    // The other window's download shows its progress here too.
    if (way?.pack === "downloading" && inTauri()) return getPack()
    end(!way ? "stopped" : way.pack === "downloading" ? "downloading" : "missing")
    if (!way) begin()
  }

  async function follow(download: Promise<boolean>) {
    setState("downloading")
    const ok = await download
    if (state() !== "downloading") return
    if (inTauri()) setWhy(FAILURES[whyFailed() ?? ""])
    setState(ok ? "downloaded" : "not-downloaded")
  }

  // Runs from the press itself: a browser refuses a download without one.
  async function getPack() {
    const lang = ways()[0]?.lang
    const install = recognition()?.install
    if (!lang || !install) return
    const download = running() ?? install.call(recognition(), { langs: [lang], processLocally: true }).catch(() => false).finally(() => downloads.delete(lang))
    downloads.set(lang, download)
    await follow(download)
  }

  function listen(way: Way) {
    const one = new (recognition()!)()
    session = one
    one.lang = way.lang
    one.interimResults = true
    // Chrome on Android repeats earlier words in a continuous session.
    one.continuous = !/Android/.test(navigator.userAgent)
    if (!way.service) one.processLocally = true
    one.onstart = () => { if (session === one && state() === "starting") setState("listening") }
    one.onresult = (e) => { if (session === one) hear(Array.from(e.results), way) }
    one.onerror = (e) => { if (session === one) fail(e.error, way) }
    // Without a press: the microphone went, or too many words wait.
    if (inTauri()) one.onaudioend = () => { if (session === one && state() === "listening") setState("stopping") }
    one.onend = () => { if (session === one) end("paused") }
    setState("starting")
    try { one.start() } catch { end("stopped") }
  }

  function hear(results: Heard[], way: Way) {
    const text = box.text()
    const from = said.text ? said.from : box.caret()
    const to = from + said.text.length
    // Something else emptied or replaced the text.
    if (text.slice(from, to) !== said.text) return end("paused")
    const gap = /^(zh|ja|th)\b/.test(way.lang) ? "" : " "
    const join = (part: Heard[]) => part.map((r) => r[0].transcript.trim()).filter(Boolean).join(gap)
    const sure = join(results.filter((r) => r.isFinal))
    const all = join(results)
    if (!all) return
    if (way.service) localStorage.setItem(serviceKey(way.service), "worked")
    const [before, after] = [text.slice(0, from), text.slice(to)]
    const lead = before && !/\s$/.test(before) ? gap : ""
    said = { from, text: lead + all + (/^[\p{L}\p{N}]/u.test(after) ? gap : "") }
    box.write(before + said.text + after, to)
    const start = from + lead.length
    setUnsure(all.length > sure.length ? { from: start + sure.length, to: start + all.length } : null)
  }

  function fail(error: string, way: Way) {
    // Words that were on the way are lost, so also after Pause.
    if (inTauri()) {
      setWhy(FAILURES[error])
      return end(error === "refused" ? "refused" : error === "missing" || error === "damaged" ? "missing" : "stopped")
    }
    // After Pause the person already has what they asked for.
    if (state() === "stopping") return end("paused")
    if (error === "no-speech") return end("paused")
    if (error === "not-allowed") return end("refused")
    if (error === "language-not-supported" && ways().length > 1) {
      end("idle")
      setWays((all) => all.slice(1))
      return begin()
    }
    // On the device this can mean that the pack was removed or is damaged.
    if (!way.service) return end(error === "service-not-allowed" ? "missing" : "stopped")
    if (error === "service-not-allowed") return end("no-service")
    if (error !== "network") return end("stopped")
    if (!navigator.onLine || localStorage.getItem(serviceKey(way.service)) === "worked") return end("offline")
    localStorage.setItem(serviceKey(way.service), navigator.userAgent)
    setWays((all) => all.filter((w) => w !== way))
    end("no-service")
  }

  // Every session ends here. The words already in the box stay.
  function end(next: SpeechState) {
    const last = session
    session = null
    clearTimeout(timer)
    setUnsure(null)
    setState(next === "paused" && !said.text ? "silent" : next)
    last?.abort()
    for (const done of ended.splice(0)) done()
    if (again && next === "paused") begin()
    again = false
  }

  function pause() {
    if (state() === "starting") return end("idle")
    if (state() !== "listening") return
    setState("stopping")
    session?.stop()
    timer = setTimeout(() => end("paused"), inTauri() ? LAST_WORDS_DESKTOP : LAST_WORDS)
  }

  // Clears the line, except for a download that still runs. Speak may have
  // been pressed again while a send waited for the last words, and that
  // session goes on.
  function dismiss() {
    if (!active() && !(state() === "downloading" && running())) setState("idle")
  }

  return {
    state,
    unsure,
    active,
    available: () => ways().length > 0,
    toggle: () => {
      if (state() === "stopping" && inTauri()) return void (again = true)
      if (state() === "stopping") end("paused")
      else if (active()) return pause()
      begin()
    },
    agree: () => {
      const service = ways()[0]?.service
      if (!service) return
      saveAnswer(service, box.account(), true)
      begin()
    },
    download: getPack,
    // Only the desktop app can stop a download.
    cancel: inTauri() ? () => { setState("idle"); DesktopSpeech.cancel() } : undefined,
    // Beside the line, which a screen reader would read at each step.
    progress: () => (inTauri() && state() === "downloading" ? `, ${percent()}%` : ""),
    // The person changed the text from `old` to `next`. Each result repeats
    // all of the session's words, so after an edit inside them there is no
    // telling which are new, and listening pauses.
    typed: (old: string, next: string) => {
      if (!active()) return dismiss()
      if (!said.text) return
      let from = 0
      while (from < old.length && old[from] === next[from]) from++
      let same = 0
      while (same < old.length - from && same < next.length - from && old.at(-1 - same) === next.at(-1 - same)) same++
      const moved = next.length - old.length
      if (from >= said.from + said.text.length) return
      if (old.length - same > said.from) return end("paused")
      said.from += moved
      setUnsure((at) => at && { from: at.from + moved, to: at.to + moved })
    },
    // Stops, and resolves when the last words are in the box.
    finish: async () => {
      again = false
      if (state() === "starting") end("idle")
      if (active()) {
        const last = new Promise<void>((resolve) => ended.push(resolve))
        pause()
        await last
      }
      dismiss()
    },
    pause,
    // The person left the box: nothing may listen any more.
    leave: () => { again = false; if (active()) end(state() === "starting" ? "idle" : "paused") },
    dismiss,
    // What the box says about the state.
    line: (): string => {
      const way = ways()[0]
      const language = inTauri() ? "The speech model" : way && languageName(way.lang)
      switch (state()) {
        case "idle": return ""
        case "consent": return `${way?.service?.name} gets the audio and may send it online`
        case "missing": return why() ?? `${language} is not downloaded${inTauri() ? `, ${MODEL_SIZE}` : ""}`
        case "downloading": return `Downloading ${inTauri() ? "the speech model" : language}`
        case "downloaded": return `${language} is downloaded`
        case "not-downloaded": return why() ?? "Download failed"
        case "starting": return "Starting"
        case "listening": return "Listening"
        case "stopping":
        case "paused": return "Paused"
        case "silent": return "Nothing heard"
        case "refused": return "Microphone access is off"
        case "stopped": return why() ?? "Voice stopped"
        case "offline": return "Voice needs a connection"
        case "no-service": return "No voice service"
      }
    }
  }
}

export type Speech = ReturnType<typeof createSpeech>
