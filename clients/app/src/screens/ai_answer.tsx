import { createEffect, createMemo, createSignal, For, on, onCleanup, Show, untrack, type Accessor, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { Maximize2, Plus, X } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { keepEnd } from "~/lib/keep_end";
import type { Store } from "../store";
import type { AiRun } from "../types";
import type { Nav } from "./shell";
import { busyLine, type Thread } from "../ai_session";
import { useStore } from "../solid";
import { Answer, AnswerAnnouncer, QueuedList, RunError, type ContextPart } from "./ai_bar";
import { screenContext } from "../screen_context";
import { keepFocus } from "../keep_focus";
import { noteTitle } from "../format";
import { attempt } from "../notify";
import { settingFirst } from "../run_result";
import { nameAgain } from "../point_context";
import { keysFor } from "../collection_keys";
import { captureAiAgreed, labelSealed, notesSealed } from "../suggest_setting";
import { CaptureConsent } from "./capture_consent";
import { sealedPart, TextSent } from "./text_sent";
import type { AsksAgain } from "./ai_sign_in";
import "../styles/ai_answer.css";

const SignedIn = lazy(() => import("./ai_sign_in").then((m) => ({ default: m.SignedIn })));

type Navigate = Pick<Nav, "go" | "task" | "page">;

const Stopped = (props: { run: AiRun }) => <Show when={props.run.status === "cancelled"}><p class="muted">Stopped</p></Show>;

function titleOf(store: Store, kind: string, id: string) {
  if (kind === "task") return store.tasks.get(id)?.title;
  if (kind === "project") return store.projects.get(id)?.name;
  if (kind === "event") return store.cachedEvents().find((e) => e.id === id)?.title;
  const page = kind === "page" && store.pages.get(id);
  return page ? noteTitle(page) : undefined;
}

const STEP_GAP_MS = 4000;

// Reads out what the run is doing, at most once in STEP_GAP_MS, and nothing
// once it ended: the answer is read out then.
function StepAnnouncer(props: { line: () => string }) {
  const [text, setText] = createSignal("");
  let timer: ReturnType<typeof setTimeout> | undefined;
  let last = -Infinity;
  const say = () => {
    timer = undefined;
    if (untrack(text) === props.line()) return;
    last = Date.now();
    setText(props.line());
  };
  const cancel = () => { clearTimeout(timer); timer = undefined; };
  createEffect(on(createMemo(() => props.line()), (line) => {
    if (!line) { cancel(); setText(""); }
    else if (!timer) timer = setTimeout(say, Math.max(0, last + STEP_GAP_MS - Date.now()));
  }));
  onCleanup(cancel);
  return <p class="sr-only" role="status">{text()}</p>;
}

// A thread's latest message and answer. Earlier ones fold into "2 earlier"
// and open above it. A card passes `history` when its stacked tabs also open
// them, and `narrow` when its rows fit their buttons into a narrow width.
// With `whole`, nothing folds. `off`: the parts of the screen's context that
// Try again leaves out. `said`: the line about highlighted text shows.
// `typed`: a box that keeps its own draft holds text for this thread.
// `titled`: what stands over it says the latest message.
export function ThreadBody(props: { store: Store; nav: Navigate; route: () => string; thread: Thread; off?: ReadonlySet<ContextPart>; said: boolean; typed?: boolean; send: (text: string) => void; leave?: () => void; history?: [Accessor<boolean>, (open: boolean) => void]; narrow?: boolean; whole?: boolean; titled?: boolean }) {
  const store = useStore(props.store);
  const runs = () => (store(), props.thread.runs);
  const busy = () => (store(), props.thread.busy);
  const earlier = () => runs().slice(0, -1);
  // Messages before those the server sent at first.
  const unloaded = () => (store(), props.thread.earlier ?? 0);
  const [loading, setLoading] = createSignal(false);
  const load = async () => {
    setLoading(true);
    try { await attempt(() => props.store.ai.loadEarlier(props.thread.id)); } finally { setLoading(false); }
  };
  const [open, setOpen] = props.history || createSignal(false);
  createEffect(() => {
    if (store() && props.thread.unnamed && nameAgain(props.thread, (kind, id) => titleOf(props.store, kind, id), props.route())) props.store.changed();
  });
  const again = (): AsksAgain => ({
    thread: props.thread,
    typed: () => !!props.typed,
    ask: (run, repeat) => void props.store.ai.retry(run, screenContext(props.route()), props.thread.id, props.off, props.said, repeat)
  });
  const past = () => (<>
    <Show when={unloaded()}>{(n) => <button type="button" class="ai-earlier" disabled={loading()} onClick={() => void load()}>{n()} earlier</button>}</Show>
    <For each={earlier()}>{(run) => (
      <div class="ai-run">
        <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
        <Answer store={props.store} nav={props.nav} route={props.route} run={run} latest={false} send={props.send} leave={props.leave} brief={!props.whole} narrow={!!props.narrow} whole={!!props.whole} again={again()} />
        <Show when={props.whole}><RunError run={run} store={props.store} /><Stopped run={run} /></Show>
      </div>
    )}</For>
  </>);
  return (
    <>
      {/* With a card's stacked tabs opening them, only Hide shows here. */}
      <Show when={!props.whole} fallback={past()}>
        <Show when={earlier().length && (!props.history || open())}>
          <button type="button" class="ai-earlier" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
            {open() ? "Hide earlier" : `${earlier().length + unloaded()} earlier`}
          </button>
          <Show when={open()}><div class="ai-history">{past()}</div></Show>
        </Show>
      </Show>
      <Show when={runs().at(-1)}>{(run) => (
        <div class="ai-run">
          <Show when={!props.titled}><p class="ai-prompt" title={run().prompt}>{run().prompt}</p></Show>
          <Show when={run().status === "running" && props.store.ai.signedInFor(run())}>{(name) => <SignedIn name={name()} />}</Show>
          <Answer store={props.store} nav={props.nav} route={props.route} run={run()} latest={run().status === "done" && !busy()} send={props.send} leave={props.leave} brief={!!props.narrow} narrow={!!props.narrow} whole={!!props.whole} again={again()} open hidden={props.whole || open() ? [] : earlier()} />
          <RunError run={run()} store={props.store} retry={busy() || !props.store.ai.canRetry(run(), props.thread) ? undefined : () => void props.store.ai.retry(run(), screenContext(props.route()), props.thread.id, props.off, props.said)} />
          <Show when={props.whole}><Stopped run={run()} /></Show>
        </div>
      )}</Show>
      <AnswerAnnouncer run={() => runs().at(-1)} />
      <StepAnnouncer line={() => busy() ? busyLine(runs().at(-1)) : ""} />
      <Show when={busy()}>
        <p class="ai-busy"><span class="ai-step" title={busyLine(runs().at(-1))}>{busyLine(runs().at(-1))}</span><Show when={!props.whole}><Button variant="ghost" size="sm" class="ai-stop" onClick={() => props.store.ai.cancel(props.thread.id)}>Stop</Button></Show></p>
      </Show>
      <QueuedList store={props.store} thread={props.thread} />
      <Show when={(store(), props.thread.error)}>{(error) => {
        const fix = createMemo(() => settingFirst(error()));
        return <p class="ai-error" role="alert">{fix()?.text ?? error()}<Show when={fix()}>{(page) => <>{" "}<a class="link ai-link" href={page().href}>{page().label}</a></>}</Show></p>;
      }}</Show>
    </>
  );
}

// A thread about records in encrypted collections sends their labels only
// under the capture opt-in, and one about text read from an encrypted note
// (a canvas's cards) that text.
export function Sealed(props: { store: Store; thread: Thread }) {
  const store = useStore(props.store);
  const text = () => (store(), !!(props.thread.noteText && props.thread.context?.selection));
  const refs = () => (store(), Object.keys(props.thread.context?.labels || {}));
  const named = () => refs().some((ref) => labelSealed(props.store, ref));
  const sealed = sealedPart(props.store, () => (text() || refs().length > 0) && JSON.stringify([text(), named()]), async () => {
    await keysFor(props.store).ready();
    return text() && (await notesSealed(props.store)) ? "text" : named() && "labels";
  });
  const unsent = () => { const host = sealed(); return host?.part && !(host.endpoint && captureAiAgreed(props.store, host.endpoint)) ? host : null; };
  const [asking, setAsking] = createSignal(false);
  return (
    <>
      <Show when={unsent()}>{(host) => (
        <p class="ai-sealed">
          {host().part === "text" ? "Encrypted. The text isn't sent." : refs().length > 1 ? "Encrypted. Only their ids are sent." : "Encrypted. Only its id is sent."}
          <Show when={host().endpoint}>{(endpoint) => (
            <button type="button" class="link ai-link" data-tone="quiet" onClick={() => { setAsking(true); props.store.captureChat.askAi(endpoint()); }}>{host().part === "text" ? "Send text too" : "Send name too"}</button>
          )}</Show>
        </p>
      )}</Show>
      {/* A click on Allow or Not now ends this ask. */}
      <Show when={asking() && unsent()}><div class="ai-consent" onClick={() => setAsking(false)}><CaptureConsent store={props.store} /></div></Show>
    </>
  );
}

// The title and the buttons over an answer, here and on the floating card
// (ai_anchored.tsx), which puts its own parts between them as `children`.
export function AnswerHead(props: { title: string; children?: JSX.Element; onOpen?: (() => void) | undefined; onNew?: (() => void) | undefined; waits: boolean; onClose: () => void; closeTitle?: string }) {
  return (
    <>
      <p class="ai-head-title ctx" title={props.title || undefined}>{props.title}</p>
      {props.children}
      <Show when={props.onOpen}>{(open) => <IconButton class="ai-expand" label="Open in AI" size="sm" onClick={() => open()()}><Maximize2 size={16} aria-hidden="true" /></IconButton>}</Show>
      <Show when={props.onNew}>{(start) => <IconButton label="New conversation" size="sm" disabled={props.waits} onClick={() => start()()}><Plus size={16} aria-hidden="true" /></IconButton>}</Show>
      <IconButton label="Close" title={props.closeTitle} size="sm" onClick={() => props.onClose()}><X size={16} aria-hidden="true" /></IconButton>
    </>
  );
}

// The AI's answer, above the composer it was asked from (plan U9, option B).
// The changes it proposes are also marked where they land; "Open in AI"
// shows the whole conversation, where there is one to open. `line` says under
// the answer that its buttons send highlighted text too; `said` is whether
// that shows there or at the box (text_sent.tsx). `typed` as in ThreadBody.
export function AnswerCard(props: { store: Store; thread: Thread; onNew: () => void; nav: Navigate; route: () => string; onClose: () => void; onOpen?: ((thread: string) => void) | undefined; focusBox: () => void; line?: boolean; said?: boolean; typed?: boolean }) {
  const store = useStore(props.store);
  const thread = () => (store(), props.thread);
  const send = (text: string) => void props.store.ai.ask(text, screenContext(props.route()), thread().id, undefined, !!props.said);
  const about = () => {
    const t = thread();
    const what = t.kind && t.label ? `${t.kind} ${t.label}` : t.label;
    return what && t.others?.length ? `${what} and ${t.others.length} more` : what;
  };
  // What was asked last, over its answer. Until then, what it is about.
  const asked = () => thread().runs.at(-1)?.prompt;
  const title = () => { const text = asked() || about() || "Ask AI"; return text.charAt(0).toUpperCase() + text.slice(1); };
  const begun = () => thread().runs.length > 0;
  const close = () => { props.onClose(); props.focusBox(); };
  return (
    <section class="ai-answer ai-convo" data-ai-ui aria-label="AI answer" tabIndex={-1} ref={(el) => { keepEnd(el); keepFocus(el, () => props.focusBox()); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <div class="ai-answer-head">
        <AnswerHead title={title()} waits={thread().busy || thread().queued.length > 0} onClose={close}
          onOpen={begun() && props.onOpen ? () => props.onOpen!(thread().id) : undefined}
          onNew={begun() ? () => { props.store.ai.restart(thread().id); props.onNew(); props.focusBox(); } : undefined} />
      </div>
      <Show when={asked() && about()}>{(what) => <p class="ai-answer-about">{what()}</p>}</Show>
      <Sealed store={props.store} thread={thread()} />
      <ThreadBody titled store={props.store} nav={props.nav} route={props.route} thread={thread()} said={!!props.said} typed={!!props.typed} send={send} leave={props.onClose} />
      <TextSent shown={!!props.line} />
    </section>
  );
}
