import { createSignal, onCleanup, Show, type JSX } from "solid-js"
import { Dynamic } from "solid-js/web"
import { FileText, Film, Image, Music } from "lucide-solid"

import type { Kind } from "~/capture_kinds"

import "../styles/file_frame.css"

const ICONS = { photo: Image, video: Film, sound: Music, file: FileText }

export const KindIcon = (props: { kind: Kind }) => <Dynamic component={ICONS[props.kind]} size={18} aria-hidden="true" />

// 72 seconds is "1:12"; an hour and five seconds is "1:00:05".
export function mediaLength(seconds: number) {
  const s = Math.round(seconds)
  const pad = (n: number) => String(n).padStart(2, "0")
  return s < 3600 ? `${Math.floor(s / 60)}:${pad(s % 60)}` : `${Math.floor(s / 3600)}:${pad(Math.floor(s / 60) % 60)}:${pad(s % 60)}`
}

// The address of a file on this device, until the component using it goes.
export function createFileUrl(file: File) {
  const url = URL.createObjectURL(file)
  onCleanup(() => URL.revokeObjectURL(url))
  return url
}

// The ref of a video or sound. Taken out of the page, one still loading asks
// for its file again and again after the address is revoked.
export const stopsLoading = (media: HTMLMediaElement) => onCleanup(() => { media.removeAttribute("src"); media.load() })

export const canFrame = (kind: Kind) => kind === "photo" || kind === "video"

// A photo, or a video's first picture with its length. `fallback` takes its
// place when this browser can't show the file.
export function FileFrame(props: { file: File; kind: Kind; alt: string; fallback: JSX.Element; onBroken?: () => void }) {
  const url = createFileUrl(props.file)
  const [broken, setBroken] = createSignal(false)
  const [length, setLength] = createSignal("")
  const fail = () => { setBroken(true); props.onBroken?.() }
  return (
    <Show when={!broken()} fallback={props.fallback}>
      <span class="file-frame">
        <Show when={props.kind === "video"} fallback={<img src={url} alt={props.alt} draggable={false} onError={fail} />}>
          {/* Some browsers draw no picture until the video moves off its start. */}
          <video ref={stopsLoading} src={`${url}#t=0.1`} preload="metadata" muted playsinline tabIndex={-1} aria-hidden="true" onError={fail}
            onLoadedMetadata={(e) => { const s = e.currentTarget.duration; if (Number.isFinite(s)) setLength(mediaLength(s)) }} />
          <span class="sr-only">{props.alt}</span>
          <Show when={length()}><span class="file-length">{length()}</span></Show>
        </Show>
      </span>
    </Show>
  )
}
