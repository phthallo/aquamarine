import { createEffect, createSignal, For, on, onCleanup, onMount, Show } from "solid-js"
import { Link2, Pause, Play, X } from "lucide-solid"

import type { OverLimit, Piece } from "~/capture_kinds"
import { fmtDayMonth } from "~/format"
import { pathOf, siteOf } from "~/saved_address"
import type { LinkPiece } from "~/tray_draft"
import { cn } from "~/lib/utils"
import { fileSize } from "~/markdown"
import { canFrame, createFileUrl, FileFrame, KindIcon, mediaLength, stopsLoading } from "./file_frame"
import { IconButton } from "./icon-button"
import { mediaSeconds } from "./media_seconds"

import "../styles/composer_pieces.css"

// How far a press moves before it scrolls the row.
const DRAG = 4

const counted = (n: number, noun: string) => (n ? [`${n} ${noun}${n === 1 ? "" : "s"}`] : [])

// The files and web addresses waiting in a write box, in one row that scrolls
// sideways. The row is one tab stop: the arrow keys, Home and End move between
// its buttons.
export default function ComposerPieces(props: {
  pieces: readonly Piece[]
  links: readonly LinkPiece[]
  over: ReadonlyMap<string, OverLimit>
  savedOn?: ((url: string) => Promise<string | null>) | undefined
  onRemove: (id: string) => void
  focusText: () => void
}) {
  let row!: HTMLUListElement
  const buttons = () => [...row.querySelectorAll("button")]
  const tabStop = (at?: HTMLButtonElement) => {
    const all = buttons()
    const stop = at ?? all.find((b) => b.tabIndex === 0) ?? all[0]
    for (const b of all) b.tabIndex = b === stop ? 0 : -1
  }
  onMount(() => {
    const observer = new MutationObserver(() => tabStop())
    observer.observe(row, { childList: true, subtree: true })
    tabStop()
    onCleanup(() => observer.disconnect())
  })
  const ids = () => [...props.pieces, ...props.links].map((p) => p.id)
  createEffect(on(() => ids().length, (now, before = 0) => {
    if (now > before) row.scrollLeft = row.scrollWidth
    return now
  }))

  function remove(id: string) {
    const at = ids().indexOf(id)
    const next = ids()[at + 1] ?? ids()[at - 1]
    const focused = row.contains(document.activeElement)
    props.onRemove(id)
    if (!focused) return
    if (next) row.querySelector<HTMLElement>(`[data-piece="${next}"] .piece-remove`)?.focus()
    else props.focusText()
  }
  function keydown(e: KeyboardEvent) {
    const all = buttons()
    const at = all.indexOf(e.target as HTMLButtonElement)
    const next = { ArrowRight: at + 1, ArrowLeft: at - 1, Home: 0, End: all.length - 1 }[e.key]
    if (next === undefined || at < 0 || e.altKey || e.ctrlKey || e.metaKey) return
    e.preventDefault()
    all[(next + all.length) % all.length].focus()
  }
  function wheel(e: WheelEvent) {
    if (e.deltaX || e.shiftKey || e.ctrlKey) return
    const was = row.scrollLeft
    row.scrollLeft += e.deltaY * (e.deltaMode === WheelEvent.DOM_DELTA_LINE ? 20 : 1)
    // At its end, the page scrolls.
    if (row.scrollLeft !== was) e.preventDefault()
  }
  let drag: { x: number; left: number; moved: boolean } | null = null
  function pointermove(e: PointerEvent) {
    if (!(e.buttons & 1)) drag = null
    if (!drag || (!drag.moved && Math.abs(e.clientX - drag.x) < DRAG)) return
    if (!drag.moved) row.setPointerCapture(e.pointerId)
    drag.moved = true
    row.scrollLeft = drag.left - (e.clientX - drag.x)
  }

  // Said after the row is in the page, or a screen reader skips it.
  const [said, setSaid] = createSignal("")
  createEffect(() => {
    const over = props.pieces.filter((p) => props.over.has(p.id)).map((p) => `${p.name}: ${props.over.get(p.id)}`)
    const going = [...counted(props.pieces.length - over.length, "file"), ...counted(props.links.length, "link")].join(" and ")
    const words = [...(going ? [`${going} to send`] : []), ...over].join(". ")
    const timer = setTimeout(() => setSaid(words), 100)
    onCleanup(() => clearTimeout(timer))
  })

  return (<>
    <ul ref={row} class="composer-pieces" role="list" aria-label={[props.pieces.length && "Files", props.links.length && "Links"].filter(Boolean).join(" and ") + " to send"} onKeyDown={keydown} onWheel={wheel}
      onFocusIn={(e) => {
        const button = e.target as HTMLElement
        if (button instanceof HTMLButtonElement) tabStop(button)
        button.closest("li")?.scrollIntoView?.({ block: "nearest", inline: "nearest" })
      }}
      // A press keeps the caret in the text, and a phone's keyboard open.
      onMouseDown={(e) => e.preventDefault()}
      onPointerDown={(e) => { drag = e.pointerType === "mouse" && e.button === 0 ? { x: e.clientX, left: row.scrollLeft, moved: false } : null }}
      onPointerMove={pointermove}>
      <For each={props.pieces}>{(piece) => <Item piece={piece} over={props.over.get(piece.id)} onRemove={() => remove(piece.id)} />}</For>
      <For each={props.links}>{(link) => <LinkItem link={link} savedOn={props.savedOn} onRemove={() => remove(link.id)} />}</For>
    </ul>
    <p class="sr-only" role="status">{said()}</p>
  </>)
}

function LinkItem(props: { link: LinkPiece; savedOn: ((url: string) => Promise<string | null>) | undefined; onRemove: () => void }) {
  // eslint-disable-next-line solid/reactivity -- a link never changes; the row has one item for each.
  const { id, url } = props.link
  const [saved, setSaved] = createSignal("")
  props.savedOn?.(url).then((at) => { if (at) setSaved(`Saved ${fmtDayMonth(new Date(at))}`) }, () => {})
  const under = () => saved() || pathOf(url)
  return (
    <li class="composer-piece" data-piece={id} title={url}>
      <span class="piece-icon"><Link2 size={16} aria-hidden="true" /></span>
      <span class="piece-text">
        <span class="piece-name">{siteOf(url)}</span>
        <Show when={under()}><span class="piece-size">{under()}</span></Show>
      </span>
      <IconButton label={`Remove ${siteOf(url)}${pathOf(url)}`} class="piece-remove" tabIndex={-1} onClick={() => props.onRemove()}><X size={16} aria-hidden="true" /></IconButton>
    </li>
  )
}

function Item(props: { piece: Piece; over: OverLimit | undefined; onRemove: () => void }) {
  // eslint-disable-next-line solid/reactivity -- a piece never changes; the row has one item for each.
  const { id, file, name, kind } = props.piece
  const [broken, setBroken] = createSignal(false)
  const [length, setLength] = createSignal("")
  const framed = () => canFrame(kind) && !broken()
  const icon = () => <span class="piece-icon"><KindIcon kind={kind} /></span>
  return (
    <li class="composer-piece" data-piece={id} title={name}>
      <Show when={canFrame(kind)} fallback={
        <Show when={kind === "sound" && !broken()} fallback={icon()}>
          <Sound file={file} name={name} onLength={setLength} onBroken={() => setBroken(true)} />
        </Show>
      }>
        <FileFrame file={file} kind={kind} alt={props.over ? "" : name} fallback={icon()} onBroken={() => setBroken(true)} />
      </Show>
      <Show when={!framed() || props.over}>
        <span class="piece-text">
          <span class="piece-name">{name}</span>
          <span class={cn("piece-size", props.over && "error")}>{props.over ?? (length() || fileSize(file.size))}</span>
        </span>
      </Show>
      <IconButton label={`Remove ${name}`} class="piece-remove" tabIndex={-1} onClick={() => props.onRemove()}><X size={16} aria-hidden="true" /></IconButton>
    </li>
  )
}

function Sound(props: { file: File; name: string; onLength: (length: string) => void; onBroken: () => void }) {
  let audio!: HTMLAudioElement
  const url = createFileUrl(props.file)
  const [playing, setPlaying] = createSignal(false)
  function toggle() {
    if (!audio.paused) return audio.pause()
    for (const other of audio.closest("ul")!.querySelectorAll("audio")) if (other !== audio) other.pause()
    void audio.play().catch(() => {})
  }
  return (<>
    <IconButton label={`${playing() ? "Pause" : "Play"} ${props.name}`} tabIndex={-1} onClick={toggle}>
      <Show when={playing()} fallback={<Play size={16} fill="currentColor" aria-hidden="true" />}><Pause size={16} fill="currentColor" aria-hidden="true" /></Show>
    </IconButton>
    <audio ref={(el) => { audio = el; stopsLoading(el) }} src={url} preload="metadata" onError={() => props.onBroken()} onPlay={() => setPlaying(true)} onPause={() => setPlaying(false)}
      onLoadedMetadata={() => void mediaSeconds(audio).then((s) => { if (s != null) props.onLength(mediaLength(s)) })} />
  </>)
}
