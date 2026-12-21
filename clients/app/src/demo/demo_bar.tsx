import { createSignal, For, onCleanup, Show, type JSX } from "solid-js"
import { Sparkles, X } from "lucide-solid"

import { summaryText } from "~/ai_session"
import type { Store } from "~/store"
import type { AiAction } from "~/types"
import { useStore } from "~/solid"
import { Button } from "~/ui/button"
import { IconButton } from "~/ui/icon-button"
import { OverflowMenu, type Action } from "~/ui/overflow-menu"
import { useMedia } from "~/ui/responsive"
import { ProposalRow } from "~/ui/proposal-row"
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog"
import type { DemoBackend } from "./backend"
import { FIXTURES, playable, type Fixture, type Lookup } from "./fixtures"

// Writes before the demo offers an account once by itself.
export const OFFER_AFTER = 5
const OFFERED = "demo_offered"
// Between reply paragraphs, as a streamed answer arrives.
const PARAGRAPH_MS = 450

const ROOMY = "(min-width: 1024px)"

export const SIGN_UP = "/session/new"
export const SELF_HOST = "/docs/self-hosting"

interface Playing { fixture: Fixture; shown: number; actions: AiAction[] }

// One change on one line: what it does, then its new time, muted. The
// fixtures write each summary as "<what>: <when>".
function ChangeName(props: { text: string }) {
  const at = () => props.text.indexOf(": ")
  return (
    <span class="name" title={props.text}>
      <span class="what">{at() < 0 ? props.text : props.text.slice(0, at())}</span>
      <Show when={at() >= 0}><span class="when">{props.text.slice(at() + 2)}</span></Show>
    </span>
  )
}

export function DemoShell(props: { store: Store; backend: DemoBackend; session: Storage; children: JSX.Element }) {
  const store = useStore(props.store)
  const [playing, setPlaying] = createSignal<Playing | null>(null)
  const [offer, setOffer] = createSignal(false)
  // The reply shows its first lines until "More".
  const [expanded, setExpanded] = createSignal(false)
  let timer: ReturnType<typeof setTimeout> | undefined

  const onWrite = () => {
    if (props.backend.writes >= OFFER_AFTER && !props.session.getItem(OFFERED)) {
      props.session.setItem(OFFERED, "1")
      setOffer(true)
    }
  }
  props.backend.addEventListener("write", onWrite)
  onCleanup(() => {
    props.backend.removeEventListener("write", onWrite)
    clearTimeout(timer)
  })

  // The records the questions are about, as the workspace has them now.
  const lookup = (): Lookup => {
    const s = store()
    return {
      task: (title) => [...s.tasks.values()].find((t) => t.title === title && t.status !== "done"),
      project: () => undefined,
      note: (title) => [...s.pages.values()].find((p) => p.title === title && p.kind !== "folder" && !p.archived_at)?.id
    }
  }
  const offered = () => FIXTURES.filter((f) => playable(f, lookup()))

  // The answer opens beside what it is about: the question's note, else Today.
  const play = (fixture: Fixture) => {
    clearTimeout(timer)
    const note = fixture.note ? lookup().note(fixture.note) : undefined
    location.hash = note ? `#/page/${note}` : "#/today"
    setExpanded(false)
    setPlaying({ fixture, shown: 0, actions: [] })
    const step = () => {
      const now = playing()
      if (!now || now.fixture !== fixture) return
      if (now.shown < fixture.reply.length) {
        setPlaying({ ...now, shown: now.shown + 1 })
        timer = setTimeout(step, PARAGRAPH_MS)
      } else {
        setPlaying({ ...now, actions: props.backend.play(fixture) })
      }
    }
    timer = setTimeout(step, PARAGRAPH_MS)
  }

  const close = () => {
    clearTimeout(timer)
    setPlaying(null)
  }

  const acceptAll = async () => {
    for (const action of playing()?.actions ?? []) {
      if (props.store.ai.latest(action).status === "proposed") await props.store.ai.decide(props.store.ai.latest(action), "apply")
    }
  }

  const reset = () => {
    props.backend.reset()
    props.session.removeItem(OFFERED)
    location.hash = ""
    void props.backend.written().then(() => location.reload())
  }

  // The bar holds all three questions only where they fit beside the rest.
  const roomy = useMedia(ROOMY)
  const actions = (): Action[] => [
    ...offered().map((f): Action => ({ label: f.label, icon: Sparkles, run: () => play(f), collapse: roomy() ? "never" : "full" })),
    { label: "Start over", run: reset, collapse: "full" },
    { label: "Keep using it", run: () => setOffer(true), primary: true }
  ]

  const latest = (a: AiAction) => store().ai.latest(a)
  const waiting = () => (playing()?.actions ?? []).filter((a) => latest(a).status === "proposed").length

  return (
    <div class="demo">
      <header class="demo-bar">
        <span class="demo-name">Demo</span>
        <OverflowMenu class="demo-actions" actions={actions()} label="Demo actions" />
      </header>
      <div class="demo-body">
        <div class="demo-app">{props.children}</div>
        <Show when={playing()}>{(p) => (
          <aside class="demo-answer" aria-label={p().fixture.prompt} onKeyDown={(e) => { if (e.key === "Escape") close() }}>
            <header>
              <h2>{p().fixture.prompt}</h2>
              <IconButton label="Close" onClick={close}><X size={16} /></IconButton>
            </header>
            <div class="demo-scroll">
              <div class="demo-reply" classList={{ open: expanded() }} aria-live="polite">
                <For each={p().fixture.reply.slice(0, expanded() ? p().shown : Math.min(1, p().shown))}>{(paragraph) => <p>{paragraph}</p>}</For>
              </div>
              <Show when={p().fixture.reply.length > 1 && p().shown > 0}>
                <Button variant="link" size="sm" class="demo-more" aria-expanded={expanded()} onClick={() => setExpanded(!expanded())}>{expanded() ? "Less" : "More"}</Button>
              </Show>
              <Show when={p().actions.length}>
                <ul class="demo-changes">
                  <For each={p().actions}>{(action) => (
                    <ProposalRow as="li" class="demo-change" store={props.store} action={latest(action)} icons name={<ChangeName text={summaryText(action)} />} />
                  )}</For>
                </ul>
              </Show>
            </div>
            <Show when={waiting() > 1}>
              <footer>
                <Button size="sm" onClick={() => void acceptAll()}>Accept all</Button>
              </footer>
            </Show>
          </aside>
        )}</Show>
      </div>
      <Dialog open={offer()} onOpenChange={setOffer}>
        <DialogContent class="demo-offer" sheet={false}>
          <DialogTitle>Keep using Aquamarine</DialogTitle>
          <p>What you made here stays in this browser.</p>
          <div class="form-actions">
            <Button as="a" href={SIGN_UP}>Sign up</Button>
            <Button as="a" variant="outline" href={SELF_HOST}>Self-host</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
