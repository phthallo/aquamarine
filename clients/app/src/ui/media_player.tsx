// Plays a video or a sound that is on this device already, with the browser's
// own controls.
import { createSignal, Show } from "solid-js"
import { render } from "solid-js/web"

import type { Kind } from "../capture_kinds"
import { notice } from "../notify"
import { inTauriMobile } from "../platform"
import type { Store } from "../store"
import { Button } from "./button"
import { stopsLoading } from "./file_frame"
import { mediaSeconds } from "./media_seconds"

import "../styles/media.css"

export function MediaPlayer(props: { url: string; kind: Kind; name: string; onDownload: () => void }) {
  const [broken, setBroken] = createSignal(false)
  const ready = async (media: HTMLMediaElement) => {
    // A browser that knows a video's sound but not its picture plays the sound alone.
    if (media instanceof HTMLVideoElement && !media.videoWidth) return setBroken(true)
    await mediaSeconds(media)
    media.play().catch(() => {})
  }
  return (
    <Show when={!broken()} fallback={
      <span class="media-off">This file can't be played here<Button size="sm" variant="secondary" onClick={() => props.onDownload()}>Download</Button></span>
    }>
      <Show when={props.kind === "video"} fallback={
        <audio ref={stopsLoading} class="media-player" src={props.url} controls aria-label={props.name} onError={() => setBroken(true)} onLoadedMetadata={(e) => void ready(e.currentTarget)} />
      }>
        {/* The Android app's web view has no full screen (wry's RustWebChromeClient.kt, onShowCustomView). */}
        <video ref={stopsLoading} class="media-player" src={props.url} controls playsinline controlslist={inTauriMobile() ? "nofullscreen" : undefined} aria-label={props.name} onError={() => setBroken(true)} onLoadedMetadata={(e) => void ready(e.currentTarget)} />
      </Show>
    </Show>
  )
}

// Fetches the file of a card (media_card.ts) and plays it in the card's place.
export async function playInPlace(store: Store, card: HTMLElement) {
  if (card.ariaBusy) return
  const { attachment: name = "", media } = card.dataset
  const { attachments } = store
  card.ariaBusy = "true"
  const url = await attachments.url(name)
  card.ariaBusy = null
  if (!card.isConnected) return
  if (!url) return notice({ kind: "failed", text: `Couldn't open ${name}. Try again.` })
  const focused = card.contains(document.activeElement)
  const place = document.createElement("span")
  place.className = "media-place"
  // The canvas leaves the presses in it alone.
  place.dataset.canvasLive = ""
  card.replaceWith(place)
  render(() => <MediaPlayer url={url} kind={media as Kind} name={name} onDownload={() => void attachments.download(name)} />, place)
  if (focused) place.querySelector<HTMLElement>(".media-player")?.focus()
}
