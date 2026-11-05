import { createSignal, For, onCleanup, Show } from "solid-js";
import type { Store } from "../store";
import type { AiAction, AiContext, AiRun } from "../types";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { attempt } from "../notify";

const SELECTION_LIMIT = 8000;
const REFS_LIMIT = 20;

// Rows and blocks that stand for a record carry `data-ref="task:<id>"`
// (or event:, page:). A record is selected when the text selection runs
// through its element, or when it has focus or is under the pointer.
export function collectContext(route: string, withSelection: boolean, doc: Document = document): AiContext {
  const [head, id] = route.split("/");
  const context: AiContext = { screen: head };
  if (head === "page" && id) context.page_id = id;
  if (!withSelection) return context;

  const selection = doc.getSelection();
  const text = selection?.toString().trim();
  if (text) context.selection = text.slice(0, SELECTION_LIMIT);

  const refs = new Set<string>();
  const range = selection && selection.rangeCount && !selection.isCollapsed ? selection.getRangeAt(0) : null;
  if (range) doc.querySelectorAll<HTMLElement>("[data-ref]").forEach((el) => { if (range.intersectsNode(el)) refs.add(el.dataset.ref!); });
  for (const el of [doc.activeElement, ...doc.querySelectorAll(":hover")].reverse()) {
    const ref = (el as HTMLElement | null)?.closest?.<HTMLElement>("[data-ref]")?.dataset.ref;
    if (ref) { refs.add(ref); break; }
  }
  for (const ref of [...refs].slice(0, REFS_LIMIT)) {
    const [kind, refId] = ref.split(":");
    const key = kind === "task" ? "task_ids" : kind === "event" ? "event_ids" : kind === "page" ? "page_ids" : null;
    if (key && refId) (context[key] ||= []).push(refId);
  }
  return context;
}

function describe(context: AiContext) {
  const count = (n: number | undefined, one: string) => (n ? `${n} ${one}${n === 1 ? "" : "s"}` : null);
  return [
    context.selection ? "selected text" : null,
    context.page_id ? "this page" : null,
    count(context.task_ids?.length, "task"),
    count(context.event_ids?.length, "event"),
    count(context.page_ids?.length, "page")
  ].filter(Boolean).join(", ");
}

const STATUS: Record<AiAction["status"], string> = { proposed: "", applied: "Done", rejected: "Skipped", failed: "Failed", undone: "Undone" };

// The AI command bar. Every change the model wants comes back as a proposed
// action the user accepts or skips; accepted workspace changes can be undone.
export function AiBar(props: { store: Store; context: AiContext; onClose: () => void }) {
  const api = () => props.store.api;
  const [prompt, setPrompt] = createSignal("");
  const [busy, setBusy] = createSignal(false);
  const [run, setRun] = createSignal<AiRun | null>(null);
  const [error, setError] = createSignal<string | null>(null);

  let closed = false;
  onCleanup(() => { closed = true; });

  async function ask() {
    const text = prompt().trim();
    if (!text || busy()) return;
    setBusy(true);
    setError(null);
    try {
      let current = await api().aiRun(text, props.context);
      setRun(current);
      setPrompt("");
      // The run works in the background; check quickly once, then every second.
      for (let delay = 300; current.status === "running" && !closed; delay = 1000) {
        await new Promise((r) => setTimeout(r, delay));
        current = await api().aiRunStatus(current.id);
        setRun(current);
      }
      if (current.status === "failed") setError(current.error || "The request failed.");
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const replace = (action: AiAction) => setRun({ ...run()!, actions: run()!.actions.map((a) => (a.id === action.id ? action : a)) });
  async function act(action: AiAction, verb: "apply" | "reject" | "undo") {
    const call = verb === "apply" ? api().applyAiAction : verb === "reject" ? api().rejectAiAction : api().undoAiAction;
    const ok = await attempt(async () => replace(await call.call(api(), action.id)));
    if (ok && verb !== "reject" && !action.remote) props.store.refresh();
  }
  // Another service's actions cannot be undone, so each is accepted on its own.
  async function applyAll() {
    for (const action of bulk()) {
      const ok = await attempt(async () => replace(await api().applyAiAction(action.id)));
      if (!ok) break;
    }
    props.store.refresh();
  }
  const bulk = () => run()?.actions.filter((a) => a.status === "proposed" && !a.remote) || [];

  function keydown(e: KeyboardEvent) {
    if (e.key === "Enter" && !e.shiftKey && !e.isComposing) {
      e.preventDefault();
      ask();
    }
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) props.onClose(); }}>
      <DialogContent class="ai-bar block max-w-[640px] gap-0 p-0 top-[12vh] translate-y-0 data-[expanded]:animate-none data-[closed]:animate-none" closeButton={false}>
        <DialogTitle class="sr-only">Ask AI</DialogTitle>
        <textarea
          rows={2}
          placeholder="Ask, or describe a change"
          aria-label="Ask AI"
          value={prompt()}
          disabled={busy()}
          onInput={(e) => setPrompt(e.currentTarget.value)}
          onKeyDown={keydown}
          ref={(el) => queueMicrotask(() => el.focus())}
        />
        <div class="ai-context muted">
          <Show when={describe(props.context)} fallback="No selection">{(text) => <>With {text()}</>}</Show>
          <Show when={busy()}><span class="ai-busy">Working…</span></Show>
        </div>
        <Show when={error()}><p class="ai-error" role="alert">{error()}</p></Show>
        <Show when={run()}>{(r) => (
          <div class="ai-result">
            <Show when={r().reply}><p class="ai-reply">{r().reply}</p></Show>
            <Show when={r().status === "failed" && r().error}><p class="ai-error" role="alert">{r().error}</p></Show>
            <Show when={r().actions.length}>
              <ul class="ai-actions">
                <For each={r().actions}>{(action) => (
                  <li data-status={action.status}>
                    <span class="summary">{action.summary}</span>
                    <Show when={Object.keys(action.arguments || {}).length}>
                      <details class="ai-args" open={action.remote && action.status === "proposed"}>
                        <summary>{action.remote ? `Sent to ${action.server}` : "Details"}</summary>
                        <dl>
                          <For each={Object.entries(action.arguments)}>{([key, value]) => (
                            <><dt>{key}</dt><dd>{typeof value === "string" ? value : JSON.stringify(value, null, 2)}</dd></>
                          )}</For>
                        </dl>
                      </details>
                    </Show>
                    <Show when={action.error}><span class="hint">{action.error}</span></Show>
                    <span class="row">
                      <Show when={action.status === "proposed"}>
                        <Button size="sm" onClick={() => act(action, "apply")}>Accept</Button>
                        <Button size="sm" variant="outline" onClick={() => act(action, "reject")}>Skip</Button>
                      </Show>
                      <Show when={action.status === "applied" && action.undoable}>
                        <Button size="sm" variant="outline" onClick={() => act(action, "undo")}>Undo</Button>
                      </Show>
                      <Show when={STATUS[action.status]}><span class="muted">{STATUS[action.status]}</span></Show>
                    </span>
                  </li>
                )}</For>
              </ul>
              <Show when={bulk().length > 1}>
                <div class="form-actions"><Button size="sm" onClick={applyAll}>Accept all</Button></div>
              </Show>
            </Show>
          </div>
        )}</Show>
      </DialogContent>
    </Dialog>
  );
}
