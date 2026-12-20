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
import { FIXTURES, type Fixture } from "./fixtures"

// Writes before the demo offers an account once by itself.
export const OFFER_AFTER = 5
const OFFERED = "demo_offered"
// Between reply paragraphs, as a streamed answer arrives.
const PARAGRAPH_MS = 450

const ROOMY = "(min-width: 1024px)"

export const SIGN_UP = "/session/new"
export const SELF_HOST = "/docs/self-hosting"

interface Playing { fixture: Fixture; shown: number; actions: AiAction[] }

export function DemoShell(props: { store: Store; backend: DemoBackend; session: Storage; children: JSX.Element }) {
  const store = useStore(props.store)
  const [playing, setPlaying] = createSignal<Playing | null>(null)
  const [offer, setOffer] = createSignal(false)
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

  const play = (fixture: Fixture) => {
    clearTimeout(timer)
    if (fixture.note) {
      const note = [...props.store.pages.values()].find((p) => p.title === fixture.note)
      if (note) location.hash = `#/page/${note.id}`
    }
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
    location.reload()
  }

  // The bar holds all three questions only where they fit beside the rest.
  const roomy = useMedia(ROOMY)
  const actions = (): Action[] => [
    ...FIXTURES.map((f): Action => ({ label: f.label, icon: Sparkles, run: () => play(f), collapse: roomy() ? "never" : "full" })),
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
          <aside class="demo-answer" aria-label={p().fixture.prompt}>
            <header>
              <h2>{p().fixture.prompt}</h2>
              <IconButton label="Close" onClick={close}><X size={16} /></IconButton>
            </header>
            <div class="demo-scroll">
              <div class="demo-reply" aria-live="polite">
                <For each={p().fixture.reply.slice(0, p().shown)}>{(paragraph) => <p>{paragraph}</p>}</For>
              </div>
              <Show when={p().actions.length}>
                <ul class="demo-changes">
                  <For each={p().actions}>{(action) => (
                    <ProposalRow as="li" class="demo-change" store={props.store} action={latest(action)} name={<span class="name">{summaryText(action)}</span>} />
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
