import { createResource, createSignal, For, Show, type Accessor } from "solid-js";
import { X } from "lucide-solid";
import { Button } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { keepEnd } from "~/lib/keep_end";
import type { Store } from "../store";
import type { AiRun } from "../types";
import type { Nav } from "./shell";
import type { Thread } from "../ai_session";
import { useStore } from "../solid";
import { Answer, AnswerAnnouncer, QueuedList, RunError, type ContextPart } from "./ai_bar";
import { screenContext } from "../screen_context";
import { keepFocus } from "../keep_focus";
import { keysFor } from "../collection_keys";
import { aiHost, captureAiAgreed, labelSealed, notesSealed } from "../suggest_setting";
import { CaptureConsent } from "./capture_consent";
import "../styles/ai_answer.css";

type Navigate = Pick<Nav, "go" | "task" | "page">;

const Stopped = (props: { run: AiRun }) => <Show when={props.run.status === "cancelled"}><p class="muted">Stopped</p></Show>;

// A thread's latest message and answer. Earlier ones fold into "2 earlier"
// and open above it. A card passes `history` when its stacked tabs also open
// them, and `narrow` when its rows fit their buttons into a narrow width.
// With `whole`, nothing folds. `off`: the parts of the screen's context that
// Try again leaves out.
export function ThreadBody(props: { store: Store; nav: Navigate; route: () => string; thread: Thread; off?: ReadonlySet<ContextPart>; send: (text: string) => void; other: () => void; leave?: () => void; history?: [Accessor<boolean>, (open: boolean) => void]; narrow?: boolean; whole?: boolean }) {
  const store = useStore(props.store);
  const runs = () => (store(), props.thread.runs);
  const busy = () => (store(), props.thread.busy);
  const earlier = () => runs().slice(0, -1);
  const [open, setOpen] = props.history || createSignal(false);
  const past = () => (
    <For each={earlier()}>{(run) => (
      <div class="ai-run">
        <p class="ai-prompt" title={run.prompt}>{run.prompt}</p>
        <Answer store={props.store} nav={props.nav} route={props.route} run={run} latest={false} send={props.send} other={props.other} leave={props.leave} brief={!props.whole} narrow={!!props.narrow} whole={!!props.whole} />
        <Show when={props.whole}><RunError run={run} store={props.store} /><Stopped run={run} /></Show>
      </div>
    )}</For>
  );
  return (
    <>
      {/* With a card's stacked tabs opening them, only Hide shows here. */}
      <Show when={!props.whole} fallback={past()}>
        <Show when={earlier().length && (!props.history || open())}>
          <button type="button" class="ai-earlier" aria-expanded={open() ? "true" : "false"} onClick={() => setOpen(!open())}>
            {open() ? "Hide earlier" : `${earlier().length} earlier`}
          </button>
          <Show when={open()}><div class="ai-history">{past()}</div></Show>
        </Show>
      </Show>
      <Show when={runs().at(-1)}>{(run) => (
        <div class="ai-run">
          <p class="ai-prompt" title={run().prompt}>{run().prompt}</p>
          <Answer store={props.store} nav={props.nav} route={props.route} run={run()} latest={run().status === "done" && !busy()} send={props.send} other={props.other} leave={props.leave} brief={!!props.narrow} narrow={!!props.narrow} whole={!!props.whole} />
          <RunError run={run()} store={props.store} retry={busy() ? undefined : () => void props.store.ai.retry(run(), screenContext(props.route()), props.thread.id, props.off)} />
          <Show when={props.whole}><Stopped run={run()} /></Show>
        </div>
      )}</Show>
      <AnswerAnnouncer run={() => runs().at(-1)} />
      <Show when={busy()}>
        <p class="ai-busy" role="status">Working… <Show when={!props.whole}><Button variant="ghost" size="sm" class="ai-stop" onClick={() => props.store.ai.cancel(props.thread.id)}>Stop</Button></Show></p>
      </Show>
      <QueuedList store={props.store} thread={props.thread} />
      <Show when={(store(), props.thread.error)}>{(error) => <p class="ai-error" role="alert">{error()}</p>}</Show>
    </>
  );
}

// A thread about records in encrypted collections sends their labels only
// under the capture opt-in, and one about text read from an encrypted note
// (a canvas's cards) that text.
export function Sealed(props: { store: Store; thread: Thread }) {
  const store = useStore(props.store);
  const [sealed] = createResource(() => {
    const t = props.thread;
    const text = !!(t.noteText && t.context?.selection);
    return (t.context?.labels || text) && ([t.context?.labels, text] as const);
  }, async ([labels, text]) => {
    try { await keysFor(props.store).ready(); } catch { return null; }
    if (text && (await notesSealed(props.store))) return { ...(await aiHost(props.store)), text: true };
    return labels && Object.keys(labels).some((ref) => labelSealed(props.store, ref)) ? { ...(await aiHost(props.store)), text: false } : null;
  });
  const unsent = () => { store(); const host = sealed(); return host && !(host.endpoint && captureAiAgreed(props.store, host.endpoint)) ? host : null; };
  const [asking, setAsking] = createSignal(false);
  return (
    <>
      <Show when={unsent()}>{(host) => (
        <p class="ai-sealed">
          {host().text ? "Encrypted. The text isn't sent." : Object.keys(props.thread.context?.labels || {}).length > 1 ? "Encrypted. Only their ids are sent." : "Encrypted. Only its id is sent."}
          <Show when={host().endpoint}>{(endpoint) => (
            <button type="button" class="link ai-link" data-tone="quiet" onClick={() => { setAsking(true); props.store.captureChat.askAi(endpoint()); }}>{host().text ? "Send text too" : "Send name too"}</button>
          )}</Show>
        </p>
      )}</Show>
      {/* A click on Allow or Not now ends this ask. */}
      <Show when={asking() && unsent()}><div class="ai-consent" onClick={() => setAsking(false)}><CaptureConsent store={props.store} /></div></Show>
    </>
  );
}

// The AI's answer, above the composer it was asked from (plan U9, option B).
// The changes it proposes are also marked where they land; "Open in AI"
// shows the whole conversation, where there is one to open.
export function AnswerCard(props: { store: Store; nav: Navigate; route: () => string; onClose: () => void; onOpen?: ((thread: string) => void) | undefined; focusBox: () => void }) {
  const store = useStore(props.store);
  const thread = () => (store(), props.store.ai.thread);
  const send = (text: string) => void props.store.ai.ask(text, screenContext(props.route()), thread().id);
  const about = () => {
    const t = thread();
    const what = t.kind && t.label ? `${t.kind} · ${t.label}` : t.label;
    return what && t.others?.length ? `${what} and ${t.others.length} more` : what;
  };
  const close = () => { props.onClose(); props.focusBox(); };
  return (
    <section class="ai-answer ai-convo" data-ai-ui aria-label="AI answer" tabIndex={-1} ref={(el) => { keepEnd(el); keepFocus(el, () => props.focusBox()); }}
      onKeyDown={(e) => { if (e.key === "Escape" && !e.isComposing) { e.preventDefault(); e.stopPropagation(); close(); } }}>
      <div class="ai-answer-head">
        <p>{about() ? `Ask AI · ${about()}` : "Ask AI"}</p>
        <IconButton label="Close" size="sm" onClick={close}><X size={16} aria-hidden="true" /></IconButton>
      </div>
      <Sealed store={props.store} thread={thread()} />
      <ThreadBody store={props.store} nav={props.nav} route={props.route} thread={thread()} send={send} other={props.focusBox} leave={props.onClose} />
      <p class="ai-answer-foot" hidden={!thread().runs.length}>
        <Show when={props.onOpen}>{(open) => (
          <button type="button" class="link ai-link" data-tone="quiet" onClick={() => open()(thread().id)}>Open in AI</button>
        )}</Show>
        <Show when={thread().runs.length && !thread().busy}>
          <button type="button" class="link ai-link" data-tone="quiet" onClick={() => { props.store.ai.restart(thread().id); props.onClose(); props.focusBox(); }}>New conversation</button>
        </Show>
      </p>
    </section>
  );
}
