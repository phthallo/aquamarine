// The body of each canvas card: a note or file, text (or the one record it
// links to), a web link or a group's label. The surface draws the frame,
// handles and selection; these draw what is inside it.

import { createEffect, createMemo, createResource, createSignal, lazy, Match, onCleanup, Show, Suspense, Switch } from "solid-js";
import type { Store } from "../../store";
import type { Nav } from "../../screens/shell";
import type { Page } from "../../types";
import { render } from "../../markdown";
import { noteTitle } from "../../format";
import { attempt, finishTask } from "../../notify";
import { CheckButton } from "../../ui/check-button";
import { useStore } from "../../solid";
import { COARSE, useMedia } from "../../ui/responsive";
import { RecordCard } from "../../ui/record_card";
import { parseCoreRef } from "../../references";
import { fileNoteTitle, type CanvasNode, type FileNode, type GroupNode, type LinkNode, type TextNode } from "../model";
import type { CardSlot } from "../surface";
import { baseName, cardPage, isAttachmentPath, isImagePath, soleRecord } from "./resolve";
import "../../styles/canvas_cards.css";

const RichEditor = lazy(() => import("../../screens/page_editors").then((m) => ({ default: m.RichEditor })));

export type CardNav = Pick<Nav, "go" | "page">;
export interface Ctx { store: Store; nav: CardNav; slot: CardSlot }

// The surface calls a card once and keeps its element while the card moves
// or changes, so the body reads the node through the slot's getter.
export function CanvasCard(props: Ctx) {
  const type = props.slot.node.type;
  const node = <T extends CanvasNode>() => props.slot.node as T;
  if (type === "file") return <FileCard {...props} node={node<FileNode>} />;
  if (type === "text") return <TextCard {...props} node={node<TextNode>} />;
  if (type === "link") return <LinkCard node={node<LinkNode>} />;
  if (type === "group") return <GroupLabel {...props} node={node<GroupNode>} />;
  return <div class="card-title">{String(type)}</div>;
}

// The slot for a card drawn outside the surface, as the phone list draws
// them: drawn in full, never selected, and edited when the caller says.
export function cardSlot(o: { node: () => CanvasNode; editing: () => boolean; change: (next: CanvasNode) => void; stopEditing: () => void }): CardSlot {
  return {
    get node() { return o.node(); },
    get level() { return "full" as const; },
    get selected() { return false; },
    get editing() { return o.editing(); },
    change: o.change,
    stopEditing: o.stopEditing
  };
}

// Whether a tap on a card outside the surface starts editing it: a text card,
// tapped anywhere but on its checkbox, link or record.
export function tapEdits(node: CanvasNode, target: EventTarget | null): boolean {
  return node.type === "text" && !(target instanceof Element && target.closest("[data-canvas-live], a"));
}

// A card's accessible name where its title alone would mislead: a file card
// whose note or file is gone, and a link card, which Enter opens. Null keeps
// the surface's title.
export function cardLabel(store: Store, node: CanvasNode): string | null {
  if (node.type === "link") return `Link: ${node.url}`;
  if (node.type !== "file" || cardPage(store.pages, node)) return null;
  const name = baseName(node.file);
  if (isAttachmentPath(node.file)) return store.attachments.lookup(name) ? null : `Missing file: ${name}`;
  return `Missing ${/\.canvas$/i.test(name) ? "canvas" : "note"}: ${fileNoteTitle(node.file) ?? name.replace(/\.canvas$/i, "")}`;
}

// Loads a note's body once; the store's change event redraws the card.
function ensureBody(store: Store, page: Page | null) {
  if (!page || page.body != null || page.loading || page.locked) return;
  page.loading = true;
  void store.loadPage(page.id).catch(() => { page.loading = false; });
}

function FileCard(props: Ctx & { node: () => FileNode }) {
  const store = useStore(props.store);
  const file = () => props.node().file;
  const page = createMemo(() => (store(), cardPage(props.store.pages, props.node())));
  const attachment = () => (isAttachmentPath(file()) ? store().attachments.lookup(baseName(file())) : null);
  return (
    <Switch fallback={<Missing label={fileNoteTitle(file()) ?? baseName(file())} />}>
      <Match when={page()}>{(p) => <NoteBody store={props.store} page={p()} />}</Match>
      <Match when={attachment()}>{(a) => (
        <Show when={isImagePath(a().name) && a().url} fallback={
          <div class="card-title card-file"><a href="#" data-canvas-live onClick={(e) => { e.preventDefault(); void props.store.attachments.download(a().name); }}>{a().name}</a></div>
        }>
          {(url) => <img class="card-image" src={url()} alt={a().name} draggable={false} />}
        </Show>
      )}</Match>
    </Switch>
  );
}

// Markdown as HTML, rendered again only when the text changes or a link or
// attachment that the last render asked about changes. The store signals
// every change as one event, and a drag sends a new node per move, so the
// render must not follow either.
function useMarkdown(store: Store, text: () => string) {
  const changes = useStore(store);
  // What the last render asked, as "e:<title>" and "a:<file name>".
  let asked: string[] = [];
  const state = () => {
    const resolve = store.linkResolver();
    return asked.map((q) => {
      if (q.startsWith("e:")) return resolve(q.slice(2)) ? "1" : "0";
      const a = store.attachments.lookup(q.slice(2));
      return a ? `${a.name}>${a.url ?? ""}` : "";
    }).join("\n");
  };
  let rendered = "";
  // Equal to the state the last render saw: nothing it used has changed.
  const links = createMemo(() => (changes(), state()), undefined, { equals: (_, next) => next === rendered });
  return createMemo(() => {
    links();
    const seen = new Set<string>();
    const html = render(text(), {
      exists: (t) => { seen.add(`e:${t}`); return store.linkResolver()(t) != null; },
      attachment: (name) => { seen.add(`a:${name}`); return store.attachments.lookup(name); }
    });
    asked = [...seen];
    rendered = state();
    return html;
  });
}

export function NoteBody(props: { store: Store; page: Page }) {
  const store = useStore(props.store);
  // Re-read through the store so a loaded body or a rename redraws the card.
  const page = () => (store(), props.page);
  createEffect(() => ensureBody(props.store, page()));
  const body = createMemo(() => (page().kind !== "canvas" ? page().body?.trim() ?? "" : ""));
  const html = useMarkdown(props.store, body);
  return (
    <div class="card-note" data-ref={`page:${page().id}`}>
      <Show when={!page().locked} fallback={<div class="card-title card-locked">Encrypted note</div>}>
        <div class="card-title">{noteTitle(page())}</div>
        <Show when={body()}>
          <div class="prose card-prose" innerHTML={html()} />
        </Show>
      </Show>
    </div>
  );
}

function Missing(props: { label: string }) {
  return <div class="card-title card-missing" title={`${props.label} cannot be found`}>{props.label}</div>;
}

function TextCard(props: Ctx & { node: () => TextNode }) {
  // A moved card is a new node with the same text.
  const text = createMemo(() => props.node().text);
  const record = createMemo(() => soleRecord(text()));
  return (
    <Show when={!props.slot.editing} fallback={<TextEditor {...props} />}>
      <Show when={record()} fallback={<Prose store={props.store} text={text()} />}>
        {(r) => <RecordBody store={props.store} nav={props.nav} record={r().record} label={r().label} />}
      </Show>
    </Show>
  );
}

export function Prose(props: { store: Store; text: string }) {
  const coarse = useMedia(COARSE);
  const html = useMarkdown(props.store, () => props.text);
  return (
    <Show when={props.text.trim()} fallback={<div class="card-placeholder">{coarse() ? "Tap to write" : "Double-click to write"}</div>}>
      <div class="prose card-prose" innerHTML={html()} />
    </Show>
  );
}

// A record card: the record's chip, and for a task its checkbox, for an
// event its time.
export function RecordBody(props: { store: Store; nav: CardNav; record: string; label: string }) {
  const store = useStore(props.store);
  const core = () => parseCoreRef(props.record);
  const task = () => (core()?.kind === "task" ? store().tasks.get(core()!.id) ?? null : null);
  const cached = () => (core()?.kind === "event" ? store().cachedEvents().find((e) => e.id === core()!.id) ?? null : null);
  // An event outside the weeks the calendar has loaded is fetched once.
  const [fetched] = createResource(() => (core()?.kind === "event" && !cached() ? core()!.id : false), (id) => props.store.api.event(id).catch(() => null));
  // Read only once ready: reading a pending resource would suspend the canvas.
  const event = () => cached() ?? (fetched.state === "ready" ? fetched() : null);
  const ref = () => (core() ? `${core()!.kind === "note" ? "page" : core()!.kind}:${core()!.id}` : props.record);
  return (
    <div class="card-record" data-ref={ref()}>
      <Show when={task()}>{(t) => (
        <CheckButton class="card-check" data-canvas-live done={t().status === "done"} label={t().title}
          onCheck={() => void (t().status === "done" ? attempt(() => props.store.reopenTask(t().id)) : finishTask(props.store, t().id))} />
      )}</Show>
      <span class="card-chip" data-canvas-live><RecordCard store={props.store} nav={props.nav} record={props.record} label={props.label} /></span>
      <Show when={event()}>{(e) => <span class="card-when">{e().all_day ? "All day" : store().clock(e().starts_at)}</span>}</Show>
    </div>
  );
}

// Markdown is kept as typed; the card changes once, when editing stops.
export function TextEditor(props: Ctx & { node: () => TextNode }) {
  const store = useStore(props.store);
  const resolve = createMemo(() => store().linkResolver());
  const start = props.node().text;
  let text = start;
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    if (text !== start) props.slot.change({ ...props.node(), text });
    props.slot.stopEditing();
  };
  // The surface ends editing on Escape or a press elsewhere by unmounting
  // the editor, which fires no focusout.
  onCleanup(commit);
  return (
    <div class="card-editor" data-canvas-live
      onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit(); }}>
      <Suspense fallback={<div class="card-placeholder">Loading</div>}>
        <RichEditor body={start} onBody={(b) => { text = b; }} exists={(t) => resolve()(t) != null}
          onOpen={() => {}} ref={(focus) => queueMicrotask(focus)} />
      </Suspense>
    </div>
  );
}

function LinkCard(props: { node: () => LinkNode }) {
  const host = () => { try { return new URL(props.node().url).host; } catch { return null; } };
  return (
    <Show when={host()} fallback={<Missing label={props.node().url} />}>
      <div class="card-link">
        <a class="card-title" href={props.node().url} target="_blank" rel="noopener noreferrer" data-canvas-live>{host()}</a>
        <div class="card-url">{props.node().url}</div>
      </div>
    </Show>
  );
}

function GroupLabel(props: Ctx & { node: () => GroupNode }) {
  return (
    <Show when={props.slot.editing} fallback={<div class="canvas-group-label">{props.node().label || "Group"}</div>}>
      <GroupInput {...props} />
    </Show>
  );
}

// Enter or leaving the field keeps the name; Escape puts the old one back.
function GroupInput(props: Ctx & { node: () => GroupNode }) {
  const [draft, setDraft] = createSignal(props.node().label ?? "");
  let done = false;
  const commit = () => {
    if (done) return;
    done = true;
    const label = draft().trim();
    const node = props.node();
    if (label !== (node.label ?? "")) {
      const { label: _, ...rest } = node;
      props.slot.change(label ? { ...node, label } : rest);
    }
    props.slot.stopEditing();
  };
  onCleanup(commit);
  return (
    <input class="canvas-group-label canvas-inline-input card-group-input" data-canvas-live aria-label="Group name" value={draft()}
      ref={(el) => queueMicrotask(() => el.select())}
      onInput={(e) => setDraft(e.currentTarget.value)} onBlur={commit}
      onKeyDown={(e) => {
        if (e.key !== "Enter" && e.key !== "Escape") return;
        e.preventDefault();
        if (e.key === "Escape") setDraft(props.node().label ?? "");
        commit();
      }} />
  );
}
