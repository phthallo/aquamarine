import { createSignal, onCleanup, Show, Suspense, type JSX } from "solid-js"
import { lazy } from "../lazy"
import { Sparkles } from "lucide-solid"

import type { Store } from "~/store"
import { useStore } from "~/solid"
import { Button } from "~/ui/button"
import { OverflowMenu, type Action } from "~/ui/overflow-menu"
import { useMedia } from "~/ui/responsive"
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog"
import { isTyping, overlayOpen } from "~/keys"
import { taskSheet } from "~/screens/tasks"
import type { DemoBackend } from "./backend"
import { FIXTURES, playable, type Fixture, type Lookup } from "./fixtures"

// Loaded apart from the startup scripts, as the app loads it.
const loadCard = () => import("~/screens/ai_answer")
const AnswerCard = lazy(() => loadCard().then((m) => ({ default: m.AnswerCard })))

// Writes before the demo offers an account once by itself.
export const OFFER_AFTER = 5
const OFFERED = "demo_offered"
// How long nothing was typed before it does.
const QUIET_MS = 5000

const ROOMY = "(min-width: 1024px)"

export const SIGN_UP = "/session/new"
export const SELF_HOST = "/docs/self-hosting"

const routeNow = () => location.hash.replace(/^#\/?/, "") || "today"

export function DemoShell(props: { store: Store; backend: DemoBackend; session: Storage; children: JSX.Element }) {
  const store = useStore(props.store)
  const [answer, setAnswer] = createSignal(false)
  const [offer, setOffer] = createSignal(false)
  const [route, setRoute] = createSignal(routeNow())

  // It never opens over what the person is doing: it waits until no field has
  // the focus, nothing else is open and nothing was typed for a while.
  let typedAt = 0
  let waiting: ReturnType<typeof setInterval> | undefined
  const onKey = () => { typedAt = Date.now() }
  const offerOnce = () => {
    if (document.hidden || isTyping(document.activeElement) || overlayOpen() || Date.now() - typedAt < QUIET_MS) return
    clearInterval(waiting)
    waiting = undefined
    props.session.setItem(OFFERED, "1")
    setOffer(true)
  }
  const onWrite = () => {
    if (props.backend.writes >= OFFER_AFTER && !props.session.getItem(OFFERED)) waiting ??= setInterval(offerOnce, 1000)
  }
  const onHash = () => setRoute(routeNow())
  props.backend.addEventListener("write", onWrite)
  addEventListener("hashchange", onHash)
  addEventListener("keydown", onKey, true)
  onCleanup(() => {
    clearInterval(waiting)
    removeEventListener("keydown", onKey, true)
    props.backend.removeEventListener("write", onWrite)
    removeEventListener("hashchange", onHash)
  })

  const go = (path: string) => { location.hash = `#/${path}` }
  const nav = { go, page: (id: string) => go(`page/${id}`), task: (id: string) => void taskSheet(props.store, id) }

  // The records the questions are about, as the workspace has them now.
  const lookup = (): Lookup => {
    const s = store()
    return {
      task: (title) => [...s.tasks.values()].find((t) => t.title === title && t.status !== "done" && t.status !== "wont_do"),
      project: () => undefined,
      note: (title) => [...s.pages.values()].find((p) => p.title === title && p.kind !== "folder" && !p.archived_at)?.id
    }
  }
  const offered = () => FIXTURES.filter((f) => playable(f, lookup()))

  let box: HTMLDivElement | undefined
  let opener: HTMLElement | null = null

  // The answer shows beside what it is about: the question's note, else
  // Today. Each question is a conversation of its own, which the backend
  // answers from its fixture.
  const play = (fixture: Fixture) => {
    if (!box?.contains(document.activeElement)) opener = document.activeElement as HTMLElement | null
    const note = fixture.note ? lookup().note(fixture.note) : undefined
    go(note ? `page/${note}` : "today")
    const thread = props.store.ai.branch()
    void props.store.ai.ask(fixture.prompt, {}, thread.id)
    setAnswer(true)
    // The card's own Escape handler needs focus inside it.
    void loadCard().then(() => requestAnimationFrame(() => box?.querySelector<HTMLElement>(".ai-answer-head button")?.focus()))
  }
  // A prompt picked from the menu is gone by now, so the menu's button takes focus.
  const closeAnswer = () => {
    setAnswer(false)
    const back = opener?.isConnected ? opener : document.querySelector<HTMLElement>(".demo-actions .overflow-more")
    back?.focus()
    opener = null
  }

  // Over the bottom of the app's content area, which the sidebar's width moves.
  let body: HTMLDivElement | undefined
  const fit = (el: HTMLDivElement) => {
    const content = document.querySelector<HTMLElement>(".app > .content")
    const frame = body
    if (!content || !frame) return
    const place = () => {
      const c = content.getBoundingClientRect()
      el.style.left = `${c.left - frame.getBoundingClientRect().left}px`
      el.style.width = `${c.width}px`
    }
    place()
    const observer = new ResizeObserver(place)
    observer.observe(content)
    observer.observe(frame)
    onCleanup(() => observer.disconnect())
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

  return (
    <div class="demo">
      <header class="demo-bar">
        <span class="demo-name">Demo</span>
        <OverflowMenu class="demo-actions" actions={actions()} label="Demo actions" />
      </header>
      <div class="demo-body" ref={body}>
        <div class="demo-app">{props.children}</div>
        <Show when={answer()}>
          <div class="demo-answer" ref={(el) => { box = el; fit(el) }}>
            <Suspense>
              <AnswerCard store={props.store} thread={store().ai.thread} nav={nav} route={route} onNew={closeAnswer} onClose={closeAnswer} focusBox={() => {}} />
            </Suspense>
          </div>
        </Show>
      </div>
      <Dialog open={offer()} onOpenChange={setOffer}>
        <DialogContent class="demo-offer" sheet={false} onOpenAutoFocus={(e: Event) => { e.preventDefault(); (e.currentTarget as HTMLElement).focus() }}>
          <DialogTitle>Keep using Aquamarine</DialogTitle>
          <p>What you made here stays in this browser.</p>
          <div class="form-actions">
            <Button as="a" variant="outline" href={SELF_HOST}>Self-host</Button>
            <Button as="a" href={SIGN_UP}>Sign up</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
