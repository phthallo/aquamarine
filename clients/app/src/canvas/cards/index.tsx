// The body of each canvas card: a note or file, text (or the one record it
// links to), a web link or a group's label. The surface draws the frame,
// handles and selection; these draw what is inside it.

import { createEffect, createMemo, createResource, createSignal, Match, onCleanup, Show, Suspense, Switch, type Component } from "solid-js";
import { lazy } from "../../lazy";
import { Dynamic } from "solid-js/web";
import type { LucideProps } from "lucide-solid";
import type { Store } from "../../store";
import type { Nav } from "../../screens/shell";
import type { Page } from "../../types";
import { render } from "../../markdown_render";
import { noteTitle } from "../../format";
import { attempt, finishTask } from "../../notify";
import { isClosed, isWontDo } from "../../task_status";
import { CheckButton } from "../../ui/check-button";
import { useStore } from "../../solid";
import { COARSE, useMedia } from "../../ui/responsive";
import { RecordCard, recordIcon } from "../../ui/record_card";
import { savedPill } from "../../links";
import { parseCoreRef } from "../../references";
import { linkInfo } from "../link_info";
import { isLoading } from "../links";
import { fileNoteTitle, type CanvasNode, type FileNode, type GroupNode, type LinkNode, type TextNode } from "../model";
import { LIVE, textTitle, type CardSlot } from "../surface";
import { showDrawings } from "../../drawing/show";
import { ProjectBody } from "./project";
import { baseName, cardPage, isAttachmentPath, isImagePath, soleRecord } from "./resolve";
import "../../styles/canvas_cards.css";

const RichEditor = lazy(() => import("../../screens/rich_editor").then((m) => ({ default: m.RichEditor })));

export type CardNav = Pick<Nav, "go" | "page">;
interface Ctx { store: Store; nav: CardNav; slot: CardSlot }

// The surface calls a card once and keeps its element while the card moves
// or changes, so the body reads the node through the slot's getter.
export function CanvasCard(props: Ctx) {
  const type = props.slot.node.type;
  const node = <T extends CanvasNode>() => props.slot.node as T;
  if (type === "group") return <GroupLabel {...props} node={node<GroupNode>} />;
  // The title level draws the label the full card leads with, and mounts
  // none of the body.
  return (
    <Show when={props.slot.level === "full" || props.slot.editing} fallback={<CardHeading {...props} />}>
      {type === "file" ? <FileCard {...props} node={node<FileNode>} />
        : type === "text" ? <TextCard {...props} node={node<TextNode>} />
        : type === "link" ? <LinkCard {...props} node={node<LinkNode>} />
        : <div class="card-title">{String(type)}</div>}
    </Show>
  );
}

// A card at the title level: a note's title, a record's icon or a task's
// check state with its name, a text card's first line, a link's host.
function CardHeading(props: Ctx) {
  const n = props.slot.node;
  // Most cards are plain text, which needs nothing from the store.
  if (n.type === "text" && !soleRecord(n.text)) {
    return <div class="card-heading"><span class="card-heading-text">{textTitle((props.slot.node as TextNode).text)}</span></div>;
  }
  return <StoreHeading {...props} />;
}

function StoreHeading(props: Ctx) {
  const store = useStore(props.store);
  const node = () => props.slot.node;
  const heading = createMemo((): { text: string; icon?: Component<LucideProps> | null; done?: boolean; skipped?: boolean; missing?: boolean } => {
    store();
    const n = node();
    if (n.type === "file") {
      const page = cardPage(props.store.pages, n);
      if (page) return { text: page.locked ? "Encrypted note" : noteTitle(page) };
      const name = baseName(n.file);
      if (isAttachmentPath(n.file) && props.store.attachments.lookup(name)) return { text: name };
      return { text: fileNoteTitle(n.file) ?? name, missing: true };
    }
    if (n.type === "link") {
      const info = linkInfo(n);
      if (info) return { text: info.title };
      try { return { text: new URL(n.url).host }; } catch { return { text: n.url, missing: true }; }
    }
    if (n.type !== "text") return { text: String(n.type) };
    const sole = soleRecord(n.text);
    if (!sole) return { text: textTitle(n.text) };
    const core = parseCoreRef(sole.record);
    const task = core?.kind === "task" ? props.store.tasks.get(core.id) : undefined;
    if (task) return { text: task.title, done: task.status === "done", skipped: isWontDo(task) };
    const slash = sole.record.indexOf("/");
    const pill = savedPill(props.store, sole.record.slice(0, slash), sole.record.slice(slash + 1), sole.label);
    return { text: pill.text, icon: recordIcon(props.store, sole.record, sole.label) };
  });
  return (
    <div class="card-heading" classList={{ "card-missing": !!heading().missing, "card-heading-record": heading().icon !== undefined || heading().done !== undefined }}>
      {/* A drawn circle, not an icon component: dozens mount at once while zooming. */}
      <Show when={heading().done !== undefined}><span class="card-heading-check" classList={{ done: !!heading().done, skipped: !!heading().skipped }} aria-hidden="true" /></Show>
      <Show when={heading().icon}>{(icon) => <Dynamic component={icon()} aria-hidden="true" />}</Show>
      <span class="card-heading-text">{heading().text}</span>
    </div>
  );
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
  return node.type === "text" && !(target instanceof Element && target.closest(`${LIVE}, a`));
}

// A card's accessible name where its title alone would mislead: a file card
// whose note or file is gone, and a link card, which Enter opens. Null keeps
// the surface's title.
export function cardLabel(store: Store, node: CanvasNode): string | null {
  if (node.type === "link") return `Link: ${linkInfo(node)?.title ?? node.url}`;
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
          <div class="card-title card-file"><a href="#" data-canvas-live onClick={(e) => { e.preventDefault(); void import("../../screens/file_view").then((m) => m.openFile(props.store, a().name, props.nav)); }}>{a().name}</a></div>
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
function useMarkdown(store: Store, text: () => string, breaks = false) {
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
      breaks,
      drawings: true,
      exists: (t) => { seen.add(`e:${t}`); return store.linkResolver()(t) != null; },
      attachment: (name) => { seen.add(`a:${name}`); return store.attachments.lookup(name); }
    });
    asked = [...seen];
    rendered = state();
    return html;
  });
}

function NoteBody(props: { store: Store; page: Page }) {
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
          <div class="prose card-prose" innerHTML={html()} ref={(el) => showDrawings(el, props.store)} />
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
  const store = useStore(props.store);
  // A project this member can see; any other shows as a record that is gone.
  const projectId = (ref: string) => { const core = parseCoreRef(ref); return core?.kind === "project" && store().projects.has(core.id) ? core.id : null; };
  return (
    <Show when={!props.slot.editing} fallback={<TextEditor {...props} />}>
      <Show when={record()} fallback={<Prose store={props.store} text={text()} />}>
        {(r) => (
          <Show when={projectId(r().record)} fallback={<RecordBody store={props.store} nav={props.nav} record={r().record} label={r().label} />}>
            {(id) => <ProjectBody store={props.store} nav={props.nav} id={id()} record={r().record} height={props.node().height} />}
          </Show>
        )}
      </Show>
    </Show>
  );
}

function Prose(props: { store: Store; text: string }) {
  const coarse = useMedia(COARSE);
  // Obsidian keeps a text card's single line breaks.
  const html = useMarkdown(props.store, () => props.text, true);
  return (
    <Show when={props.text.trim()} fallback={<div class="card-placeholder">{coarse() ? "Tap to write" : "Double-click to write"}</div>}>
      <div class="prose card-prose" innerHTML={html()} ref={(el) => showDrawings(el, props.store)} />
    </Show>
  );
}

// A record card: the record's chip, and for a task its checkbox, for an
// event its time.
function RecordBody(props: { store: Store; nav: CardNav; record: string; label: string }) {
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
        <CheckButton class="card-check" data-canvas-live done={isClosed(t())} wontDo={isWontDo(t())} label={t().title}
          onCheck={() => void (isClosed(t()) ? attempt(() => props.store.reopenTask(t().id)) : finishTask(props.store, t().id))} />
      )}</Show>
      <span class="card-chip" data-canvas-live><RecordCard store={props.store} nav={props.nav} record={props.record} label={props.label} /></span>
      <Show when={event()}>{(e) => <span class="card-when">{e().all_day ? "All day" : store().clock(e().starts_at)}</span>}</Show>
    </div>
  );
}

// Markdown is kept as typed; the card changes once, when editing stops.
function TextEditor(props: Ctx & { node: () => TextNode }) {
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
  let box!: HTMLDivElement;
  return (
    <div class="card-editor" data-canvas-live ref={box}
      onFocusOut={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) commit(); }}>
      <Suspense fallback={<div class="card-placeholder">Loading</div>}>
        <RichEditor store={props.store} body={start} onBody={(b) => { text = b; }} exists={(t) => resolve()(t) != null}
          onOpen={() => {}} ref={(focus) => queueMicrotask(focus)} scroller={() => (box.closest(".canvas-list-item") ? null : box)} />
      </Suspense>
    </div>
  );
}

// The page's title over its site, under its picture when there is one and room
// for it. Until the page is read, and when it can't be, the host over the
// address. What the page says of itself is a stranger's: text only.
function LinkCard(props: Ctx & { node: () => LinkNode }) {
  const store = useStore(props.store);
  const url = () => props.node().url;
  const host = () => { try { return new URL(url()).host; } catch { return null; } };
  const info = createMemo(() => linkInfo(props.node()));
  const busy = () => isLoading(props.node().id) && !info();
  const roomy = createMemo(() => props.node().height >= PICTURE_FROM);
  const picture = createMemo(() => { const name = roomy() && info()?.picture; return name ? store().attachments.lookup(name)?.url ?? null : null; });
  return (
    <Show when={host()} fallback={<Missing label={url()} />}>
      <div class="card-link" classList={{ "card-link-pictured": !!picture() || (busy() && roomy()) }}>
        <Show when={picture()} fallback={<Show when={busy() && roomy()}><div class="card-link-picture" role="status">Loading</div></Show>}>
          {(src) => <img class="card-link-picture" src={src()} alt="" draggable={false} />}
        </Show>
        <div class="card-link-text">
          <a class="card-title" href={url()} title={url()} target="_blank" rel="noopener noreferrer" data-canvas-live>{info()?.title ?? host()}</a>
          <div class="card-url">{info()?.site ?? url()}</div>
        </div>
      </div>
    </Show>
  );
}
// The least height, in canvas units, that leaves a picture room over the title.
const PICTURE_FROM = 140;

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
