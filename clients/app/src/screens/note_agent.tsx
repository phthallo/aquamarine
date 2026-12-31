import { createEffect, createSignal, on, onCleanup, onMount, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Dialog, DialogContent, DialogTitle, openDialog } from "~/ui/dialog";
import { Button } from "~/ui/button";
import { MarkTint } from "~/ui/mark-dot";
import { WhoPicture } from "~/ui/who";
import { ApiError, staysQueued } from "../api";
import { motionOff } from "../eink";
import { INSERT_AFTER, markHue, plain } from "../editor/marks";
import { fitOf, lineOf, stands, textOf, type LineChange, type NoteEdit } from "../editor/note_edit";
import { decideChanges, FAILED, tellDecided } from "../mark_decisions";
import { notice } from "../notify";
import type { Store } from "../store";
import type { TakesText } from "./page_editor_common";
import "../styles/note_agent.css";

// An agent editing the open note (routes/ai/note_edits.rs): the line above the
// note that says who works, the agent's place in the text, and what becomes of
// each change it makes. This app decides that, as only it knows where the
// member writes: a change goes into the note, except in the paragraph the
// member is in, where it waits beside it.

const ASK_CHARS = 500;
// How long the agent's place shows before its change does.
const PLACE_MS = 600;
const AGAIN_MS = 500;
const POLL_MS = 2000;
const OFFLINE_MS = 3000;
// A change that the app the edit was started in has not decided by then is
// decided by any other one that has the note open.
const OTHERS_MS = 10_000;

const agentName = (edit: NoteEdit) => edit.name || "AI";

// The edits started in this window.
const started = new Set<string>();
// Those whose end was told.
const told = new Set<string>();
export const startedHere = (run: string) => started.has(run);

export interface Asked { agent: string; words: string }

// What the member wants, and the agent to do it. Null when dismissed.
export function askEdit(agents: { id: string; title: string }[]): Promise<Asked | null> {
  return openDialog<Asked | null>((close) => {
    const [words, setWords] = createSignal("");
    const [agent, setAgent] = createSignal(agents[0].id);
    const start = () => { if (words().trim()) close({ agent: agent(), words: words().trim() }); };
    return (
      <Dialog open onOpenChange={(next) => { if (!next) close(null); }}>
        <DialogContent class="confirm" sheetAction="Start" onCloseAutoFocus={(e: Event) => e.preventDefault()}>
          <DialogTitle>Edit with an agent</DialogTitle>
          <form class="stack" onSubmit={(e) => { e.preventDefault(); start(); }}>
            <div class="field">
              <label for="note-agent-words">What to change</label>
              <textarea id="note-agent-words" rows={3} maxLength={ASK_CHARS} autofocus value={words()} onInput={(e) => setWords(e.currentTarget.value)}
                onKeyDown={(e) => { if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) { e.preventDefault(); start(); } }} />
            </div>
            <div class="field">
              <label for="note-agent">Agent</label>
              <select id="note-agent" value={agent()} onChange={(e) => setAgent(e.currentTarget.value)}>
                {agents.map((a) => <option value={a.id}>{a.title}</option>)}
              </select>
            </div>
            <div class="form-actions">
              <Button type="submit" disabled={!words().trim()}>Start</Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>
    );
  });
}

export async function startEdit(store: Store, pageId: string, asked: Asked) {
  const { run_id } = await store.api.post<{ run_id: string }>(`/agents/${asked.agent}/asks`, { page_id: pageId, edit: true, ask: asked.words });
  started.add(run_id);
}

const shownIn = (root: HTMLElement) => root.querySelector<HTMLElement>(".ProseMirror, .cm-content, .prose");
const bare = (t: string | null) => (t ?? "").replace(/\s+/g, "");

// The element that shows `line`: a paragraph, an item, a row or a line of source.
function elementOf(root: HTMLElement, line: string): HTMLElement | null {
  const shown = shownIn(root);
  const want = bare(shown?.matches(".cm-content") ? line : plain(line).replace(/\|/g, ""));
  if (!shown || !want) return null;
  // Last first, so that an item's own paragraph comes before the item.
  const all = [...shown.querySelectorAll<HTMLElement>("p, li, h1, h2, h3, h4, h5, h6, tr, pre, .cm-line")].reverse();
  return all.find((el) => bare(el.textContent) === want) ?? all.find((el) => bare(el.textContent).includes(want)) ?? null;
}

interface Spot { tint: DOMRect | null; caret: DOMRect; clip: DOMRect }

export default function NoteAgent(props: {
  store: Store;
  pageId: string;
  edit: NoteEdit;
  body: () => string;
  // Everything typed is saved, here and on the server.
  saved: () => boolean;
  root: HTMLElement;
  takes: () => TakesText | null;
  reload: () => Promise<void>;
}) {
  const [stopping, setStopping] = createSignal(false);
  const [undoing, setUndoing] = createSignal(false);
  const works = () => props.edit.status === "running" || pending().length > 0;
  const mine = () => started.has(props.edit.run_id);
  let live = true;
  onCleanup(() => { live = false; });

  // Where the agent is: the line it changes next, or the one it changed last.
  const [place, setPlace] = createSignal<{ line: string; adds: boolean } | null>(null);
  const [spot, setSpot] = createSignal<Spot | null>(null, { equals: (a, b) => a === b || (!!a && !!b && [a.tint, a.caret, a.clip].every((rect, i) => JSON.stringify(rect) === JSON.stringify([b.tint, b.caret, b.clip][i]))) });
  let el: HTMLElement | null = null;
  let of: unknown = null;
  const measure = () => {
    const at = place();
    if (!at || !works()) { el = null; setSpot(null); return; }
    if (of !== at || !el?.isConnected) { el = elementOf(props.root, at.line); of = at; }
    if (!el) { setSpot(null); return; }
    const range = document.createRange();
    range.selectNodeContents(el);
    const rect = el.getBoundingClientRect(), end = [...range.getClientRects()].at(-1) ?? rect;
    const pane = (props.root.closest(".leaf-body, .pane, main") ?? props.root).getBoundingClientRect();
    setSpot({ tint: at.adds ? null : rect, caret: new DOMRect(end.right, end.top, 3, end.height), clip: pane });
  };
  let frame = 0;
  const soon = () => { frame ||= requestAnimationFrame(() => { frame = 0; measure(); }); };
  onMount(() => {
    document.addEventListener("scroll", soon, { capture: true, passive: true });
    window.addEventListener("resize", soon);
    const mutated = new MutationObserver(soon);
    mutated.observe(props.root, { childList: true, subtree: true, characterData: true });
    onCleanup(() => {
      cancelAnimationFrame(frame);
      document.removeEventListener("scroll", soon, { capture: true });
      window.removeEventListener("resize", soon);
      mutated.disconnect();
    });
  });
  createEffect(on([place, works], measure));
  const showPlace = () => elementOf(props.root, place()?.line ?? "")?.scrollIntoView({ block: "center", behavior: motionOff() ? "auto" : "smooth" });

  // The changes sent to the server as decided, whatever the last answer lists.
  const [decided, setDecided] = createSignal<ReadonlySet<string>>(new Set());
  const pending = () => (mine() && props.edit.status !== "cancelled" ? props.edit.held.filter((c) => !decided().has(c.id)) : []);
  // Changes whose line was not found, since when.
  const missing = new Map<string, number>();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const again = (ms: number) => { clearTimeout(timer); if (live) timer = setTimeout(() => void drive(), ms); };
  let driving = false;

  // What to do with a change now, or null to look again later.
  type Step = { change: LineChange; do: "take" | "wait" | "drop"; arguments?: Record<string, unknown> };
  function stepFor(change: LineChange): Step | null {
    if (props.edit.status === "cancelled") return null;
    const fit = fitOf(change, props.body());
    const ended = props.edit.status !== "running";
    if (fit.kind === "gone") {
      // The note may not have come yet from where the line was written.
      const since = missing.get(change.id) ?? Date.now();
      missing.set(change.id, since);
      return Date.now() - since > OFFLINE_MS ? { change, do: "drop" } : null;
    }
    missing.delete(change.id);
    if (fit.kind === "written") {
      if (change.tool !== INSERT_AFTER) return { change, do: "wait" };
      return props.saved() ? { change, do: "take", arguments: fit.arguments } : null;
    }
    if (fit.body != null && props.takes()?.touches(fit.body, lineOf(change))) return ended ? { change, do: "wait" } : null;
    return { change, do: "take" };
  }
  function nextStep(): Step | null {
    for (const change of props.edit.held) {
      if (decided().has(change.id) || (!mine() && Date.now() - Date.parse(change.at) < OTHERS_MS)) continue;
      const step = stepFor(change);
      if (step) return step;
    }
    return null;
  }

  async function carryOut(step: Step) {
    const { change } = step;
    const { api } = props.store;
    const path = `/ai/actions/${change.id}`;
    if (step.do === "take") {
      setPlace({ line: String(step.arguments?.after ?? lineOf(change)), adds: change.tool === INSERT_AFTER });
      if (!motionOff()) await new Promise((r) => setTimeout(r, PLACE_MS));
      if (!live) return;
      // The member may have come to the line meanwhile.
      if (JSON.stringify(stepFor(change)) !== JSON.stringify(step)) return;
      if (step.arguments) await api.patch(path, { arguments: step.arguments });
      const { answered, error, failure } = await decideChanges(props.store, [change.id], "accept");
      if (!answered) throw failure;
      setDecided((all) => new Set(all).add(change.id));
      if (error == null && change.tool !== INSERT_AFTER && !step.arguments && live) {
        // They wrote in it before the answer came: the line stays theirs.
        const fit = stands(change, props.body()) ? "fits" : fitOf(change, props.body()).kind;
        if (fit === "written") await api.post(`${path}/wait`);
        else if (fit === "gone") await decideChanges(props.store, [change.id], "undo");
        else setPlace({ line: textOf(change), adds: false });
      } else if (error == null) setPlace({ line: textOf(change).trimEnd().split("\n").at(-1)!, adds: true });
      // The saved note has the line otherwise, such as by another member.
      else await api.post(`${path}/wait`);
      await props.store.sync();
    } else {
      if (step.do === "wait") await api.post(`${path}/wait`);
      else await decideChanges(props.store, [change.id], "skip");
      setDecided((all) => new Set(all).add(change.id));
    }
  }

  async function drive() {
    if (driving || !live) return;
    driving = true;
    const had = decided();
    let wait = AGAIN_MS;
    let step: Step | null = null;
    try {
      for (step = nextStep(); step && live; step = nextStep()) {
        const before = decided();
        await carryOut(step);
        if (decided() === before) break;
      }
    } catch (e) {
      wait = OFFLINE_MS;
      // Refused, not unanswered: it is left to the server.
      if (step && e instanceof ApiError && !staysQueued(e)) { const { id } = step.change; setDecided((all) => new Set(all).add(id)); }
    } finally {
      driving = false;
    }
    if (!live) return;
    if (decided() !== had) void props.reload();
    if (props.edit.held.some((c) => !decided().has(c.id))) again(wait);
  }
  createEffect(on(() => props.edit.held, () => void drive()));

  // Told of the run by the live stream, and asked while there is none.
  let asking: ReturnType<typeof setTimeout> | undefined;
  onMount(() => {
    const heard = (id: string | null) => {
      if (id != null && id !== props.edit.run_id) return;
      clearTimeout(asking);
      asking = setTimeout(() => void props.reload(), 150);
    };
    props.store.runWatch.add(heard);
    const poll = setInterval(() => { if (props.edit.status === "running" && !props.store.live.up) void props.reload(); }, POLL_MS);
    onCleanup(() => { props.store.runWatch.delete(heard); clearInterval(poll); clearTimeout(asking); clearTimeout(timer); });
  });
  createEffect(on(() => props.edit.status, (now) => {
    const { edit } = props;
    if (now === "running" || !mine() || told.has(edit.run_id)) return;
    told.add(edit.run_id);
    if (now === "failed") notice({ kind: "failed", text: edit.error || `${agentName(edit)} couldn't edit this. Try again.` });
    else if (now === "done" && !edit.held.length && !edit.made.length && !decided().size) notice({ text: `${agentName(edit)} suggested no changes` });
  }));

  const stop = async () => {
    setStopping(true);
    try {
      // 404: it ended first.
      await props.store.api.post(`/working/${props.edit.run_id}/stop`).catch((e: unknown) => { if (!(e instanceof ApiError && e.status === 404)) throw e; });
      await props.reload();
    } catch (e) {
      notice({ kind: "failed", text: (e as Error).message || FAILED });
    }
    if (live) setStopping(false);
  };
  const undoAll = async () => {
    setUndoing(true);
    const ids = props.edit.made.map((c) => c.id);
    const decision = await decideChanges(props.store, ids, "undo");
    tellDecided(decision, ids.length);
    if (decision.answered) await props.store.sync();
    if (!live) return;
    setUndoing(false);
    void props.reload();
  };
  const undoable = () => props.edit.made.some((c) => stands(c, props.body()));
  const made = () => props.edit.made.length;
  const who = () => <><WhoPicture name={agentName(props.edit)} agent size="sm" /><span class="note-agent-name">{agentName(props.edit)} {works() ? "is working" : `made ${made()} ${made() === 1 ? "change" : "changes"}`}</span></>;
  return (
    <>
      <span class="note-agent" role="status" hidden={!works() && !made()}>
        <Show when={works()} fallback={<><span class="note-agent-who">{who()}</span><Show when={undoable()}><Button size="sm" variant="outline" disabled={undoing()} onClick={() => void undoAll()}>{made() > 1 ? "Undo all" : "Undo"}</Button></Show></>}>
          <button type="button" class="note-agent-who" title="Show where" onClick={showPlace}>{who()}</button>
          <Show when={props.edit.status === "running"}><Button size="sm" variant="outline" disabled={stopping()} ref={(b: HTMLButtonElement) => { if (mine()) queueMicrotask(() => { if (!document.activeElement?.closest("[contenteditable], input, textarea")) b.focus({ preventScroll: true }); }); }} onClick={() => void stop()}>Stop</Button></Show>
        </Show>
      </span>
      <Show when={spot()}>{(at) => (
        <Portal>
          <div class="note-agent-layer" aria-hidden="true" style={{ "clip-path": `inset(${Math.max(0, at().clip.top)}px ${Math.max(0, innerWidth - at().clip.right)}px ${Math.max(0, innerHeight - at().clip.bottom)}px ${Math.max(0, at().clip.left)}px)` }}>
            <Show when={at().tint}>{(rect) => <MarkTint box={{ left: rect().left - 6, top: rect().top - 2, width: rect().width + 12, height: rect().height + 4 }} hue={markHue("agent")} />}</Show>
            <span class="note-agent-caret" style={{ left: `${at().caret.left + 1}px`, top: `${at().caret.top}px`, height: `${at().caret.height}px` }} />
          </div>
        </Portal>
      )}</Show>
    </>
  );
}
