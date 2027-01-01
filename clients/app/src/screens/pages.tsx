import { createSignal, createEffect, createMemo, ErrorBoundary, on, onCleanup, onMount, For, Show, Suspense, type JSX } from "solid-js";
import { lazy } from "../lazy";
import { Dynamic } from "solid-js/web";
import type { AttachmentSource, KeptEditors, TakesText } from "./page_editor_common";
import { mergeLines } from "../text_merge";
import type { ReferenceMatch } from "../extensions/host";
import { watchItem } from "../web_watches";
import { canvasLinkTitle } from "../note_links";
import { Copy, Archive, ArchiveRestore, BookOpen, Bot, Calculator, CalendarDays, ChevronRight, CircleDot, Download, Ellipsis, Network, NotebookPen, FileCode, FilePlus, FileText, Focus, Folder, FolderPlus, Globe, History, ImageDown, LayoutDashboard, LayoutGrid, LayoutTemplate, Link, List, MessageSquare, Minimize2, Pencil, PenTool, Plus, Rows3, Scissors, Star, Tag, TextSearch, Trash2 } from "lucide-solid";
import { OverflowMenu } from "~/ui/overflow-menu";
import { mountScreen, useStore } from "../solid";
import { isLocal, type Store } from "../store";
import { isNote, isNoteOrCanvas } from "../page_kind";
import type { Nav, Screen } from "./shell";
import type { Page, Routine } from "../types";
import { TaskRow } from "./task_row";
import { NoteProposal, PendingTasks } from "./ai_inline";
import { MergePreview } from "./merge_sections";
import { tidiedNow, type Tidied } from "../note_log";
import { wasmReady } from "../wasm";
import { Button, buttonVariants } from "~/ui/button";
import { IconButton } from "~/ui/icon-button";
import { Popover, PopoverContent, PopoverTrigger } from "~/ui/popover";
import { Dialog, DialogContent, DialogTitle } from "~/ui/dialog";
import { RecordRow } from "~/ui/record-row";
import { EmptyState } from "~/ui/empty-state";
import { RoutineIcon } from "./routine_icon";
import { Segmented } from "~/ui/segmented";
import { COARSE, NARROW, inHiddenTab, useMedia, useTileSize } from "~/ui/responsive";
import { noteMore, setNoteMore, type NoteMore } from "./bottom_nav";
import { attempt, notice, undoNote } from "../notify";
import { fitTables } from "../table_fit";
import { showDrawings } from "../drawing/show";
import { parseCanvas, type FileNode } from "../canvas/model";
import { LoadState } from "./load_state";
import { editedAt, fmtDate, fmtFullDate, fmtRelative, isoDate, noteTitle, workspaceToday } from "../format";
import { tagChipClass } from "../views/task_day";
import { PageTree, type TreeHandle } from "./page_tree";
import { PathLine } from "./path_crumbs";
import { notesView, saveNotesView, type NotesView } from "../notes_view";
import { WidgetMenu } from "./widgets";
import { einkOn, onDisplayChange } from "../eink";
import { PanePageBar } from "~/ui/pane_page_bar";
import { properties, setProperties, outline, characterCount, wordCount, withoutFrontmatter, propertyFields } from "../markdown";
import { render } from "../markdown_render";
import { LIST_MARK, listBlocks, listText, markedLists } from "../live_list";
import type { ListHost } from "./live_list";
import type { DrawComposer } from "../editor/list_composer";
import { aiNoteKind, namedIn, suggestSource } from "./note_suggestions";
import { noteDay } from "../suggestions";
import { aiSuggestionsOn, notesSealed, noteSuggestMode, saveNoteSuggestMode, suggestionSaves, suggestionsOn } from "../suggest_setting";
import { PRESETS, readValuesSpec, writeValuesSpec, type ValuesSpec } from "../line_values/ai_values";
import { askValuesSpec } from "../line_values/values_dialog";
import { calculate, deviceLocale } from "../line_values/calc";
import { currencyRates } from "../line_values/rates";
import { sumsOn } from "../line_values/setting";

const READER_LOCALE = deviceLocale();

// The body with each sum the editor answers after its trailing "=" (such as
// "3 * 12.50 =") written out, so reading mode shows the same results.
// Lines in code fences and headings are left as they are.
function withSums(body: string) {
  if (!sumsOn()) return body;
  const opts = { today: isoDate(new Date()), rates: currencyRates(), locale: READER_LOCALE, order: null };
  let fenced = false;
  return body.split("\n").map((line) => {
    if (/^\s*(```|~~~)/.test(line)) fenced = !fenced;
    if (fenced || /^\s*#/.test(line) || !/=\s*$/.test(line)) return line;
    const calc = calculate(line, opts);
    return calc?.ghost ? `${line.trimEnd()} ${calc.value.text}` : line;
  }).join("\n");
}
import { KINDS, noteContext, type Kind } from "../note_context";
import { QUIET_BELOW } from "../suggest_policy";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuSeparator, DropdownMenuShortcut, DropdownMenuSub, DropdownMenuSubContent, DropdownMenuSubTrigger, DropdownMenuTrigger } from "~/ui/dropdown-menu";
import { dismissedElsewhere, noteDecisions } from "../suggest_decisions";
import { forgetDecision } from "../suggest_subject";
import { waitingForKeys as waitingFor } from "../sealing";
import type { SuggestionVerdict } from "../types";
import { TagsField, CategoryField, DateField, splitTags } from "./shared_fields";
import { inTauri, inTauriMobile, openExternal, reloadApp } from "../platform";
import { isMissingChunk, UPDATED } from "../chunks";
import { confirmArchive } from "./takedown";
import { confirm } from "./confirm";
import { openNoteHistory } from "./note_history";
import { newFromTemplate, setTemplate } from "./templates";
import { PublishButton, confirmUnpublish, copyPublicLink, unpublishWithUndo } from "./publish";
import type { Command } from "./palette";
import { keyLabel, keysOf, noteShortcut, withKeys } from "../shortcuts";
import type { Finder } from "../editor/find";
import { noteMarks, reportViewing } from "./note_marks_load";
import { hostFor } from "../extensions/host";
import { inMemory, type Upload } from "../attachments";
import type { PasteHost } from "../editor/paste";
import { openRecord } from "./open_reference";
import { handwritingOn } from "../ink/setting";
import { signalPer } from "../signal_per";
import type { MouseTool } from "../ink/surface";
import type { Target } from "../ink/cache";
import { noteOpened } from "../recent";
import type { ReferenceSource } from "./reference_picker";
import { AGENT_CLAIM, agentMatches, agentTask, askableAgents, askInPlace, editingAgents, assignToAgent, selectedBlocks } from "../agent_tasks";
import { parseAnyRef, referencePill, savedPill, type CoreKind } from "../links";
import { CORE, CORE_CLAIMS, coreMatches, savedName } from "../link_search";
import { NoteLinks } from "./note_links";
import { fillPill } from "~/ui/record_card";
import { glideTo } from "~/lib/glide";
import { notesLinking, rewriteLinks, skippedLinksNote } from "../note_rename";
import { renameLinks } from "../wikilink_rename";
import { matchTitles } from "../editor/note_titles";
import { showGraph } from "../link_open";
import { convertRecord, type ConvertMode, type RecordKind } from "../convert";
import { ConvertItems } from "./convert_menu";
import { isClosed } from "../task_status";
import { inSaved } from "../saved_folder";
import "../styles/later/note_editor.css";
import "../styles/notes.css";
import { Facts } from "~/ui/facts";

// Opens the record a reference link names in its extension's tab.
function openReference(store: Store, nav: Pick<Nav, "go">, href: string, label: string) {
  const ref = parseAnyRef(href);
  if (ref) openRecord(store, nav, ref.extensionId, ref.recordId, label);
}

// The editors carry ProseMirror and CodeMirror, which most screens never use,
// in a chunk each.
const RichEditor = lazy(() => import("./rich_editor").then((m) => ({ default: m.RichEditor })));
const SourceEditor = lazy(() => import("./source_editor").then((m) => ({ default: m.SourceEditor })));
const NoteDraft = lazy(() => import("./run_drafts").then((m) => ({ default: m.NoteDraft })));
const NoteGallery = lazy(() => import("./note_gallery").then((m) => ({ default: m.NoteGallery })));
const FolderCrumbs = lazy(() => import("./note_gallery").then((m) => ({ default: m.FolderCrumbs })));
const NoteMarks = lazy(() => import("./note_marks"));
const loadAgent = () => import("./note_agent");
const NoteAgent = lazy(loadAgent);
const SavedTools = lazy(() => import("./saved_tools"));
// The pen layer is fetched alongside the surface and cards, not after them.
const CanvasInk = lazy(() => import("../canvas/ink_layer").then((m) => ({ default: m.InkLayer })));
const CanvasPage = lazy(() => { void CanvasInk.preload(); return import("../canvas/canvas_page"); });
const CanvasList = lazy(() => import("../canvas/card_list"));
// Handwriting over a note in read mode, only once the setting is on.
const InkSurface = lazy(() => import("../ink/surface"));

// The note's text stays readable when the editor can't load.
function EditorFailed(props: { error: unknown; body: string }) {
  const missing = isMissingChunk(props.error);
  return (
    <div class="editor-failed" role="alert">
      <p>{missing ? UPDATED : "The editor didn't load. Reload to try again."}</p>
      <Button size="sm" onClick={reloadApp}>Reload</Button>
      <pre class="editor-failed-body">{props.body}</pre>
    </div>
  );
}

// Pages in their folders and sections, with the archived ones below, closed
// until asked for.
// `pane`: a pane's own Gallery / List, kept apart from this device's, and
// the pane's header, whose settings menu then holds the switch.
export function Pages(props: { store: Store; nav: Pick<Nav, "page" | "newPage" | "daily" | "openTab">; folderId?: () => string | null; pane?: NotesPane }) {
  const store = useStore(props.store);
  let tree: TreeHandle | undefined;
  const [showArchived, setShowArchived] = createSignal(false);
  const [deviceView, setView] = createSignal<NotesView>(notesView());
  const view = () => (props.pane ? props.pane.view() ?? "list" : deviceView());
  const chooseView = (next: NotesView) => {
    if (props.pane) return props.pane.setView(next);
    setView(next);
    saveNotesView(next);
  };
  // A folder opened in the gallery; the tree shows every folder at once.
  const folder = () => (view() === "gallery" ? props.folderId?.() ?? null : null);
  const folderPage = () => { const id = folder(); return id ? store().pages.get(id) : undefined; };
  // A new note goes in the folder shown, or in the list in the one last pressed,
  // as from the sidebar.
  const into = () => {
    const parent = view() === "list" ? tree?.current() : folder();
    if (parent && view() === "list") tree?.expand(parent);
    return parent ?? null;
  };
  const newNote = () => props.nav.newPage(undefined, into() ?? undefined);
  // Folders and sections are named in the tree's rename field, so the tree
  // shows for it; the device's saved view stays as it was.
  const create = (kind: "folder" | "section") => {
    if (view() === "list") return tree?.create(kind);
    if (props.pane) props.pane.setView("list"); else setView("list");
    queueMicrotask(() => tree?.create(kind));
  };
  // On a phone the view switch is an item in the More menu.
  const phone = useMedia(NARROW);
  const viewAction = () => (view() === "gallery"
    ? { label: "List view", icon: List, collapse: "full" as const, run: () => chooseView("list") }
    : { label: "Gallery view", icon: LayoutGrid, collapse: "full" as const, run: () => chooseView("gallery") });
  return (
    <>
      <header class="notes-head">
        {/* The phone's top bar already says "Notes"; a folder's name adds to it. */}
        <h1 classList={{ "repeats-bar": !folderPage() }}>{folderPage()?.title || "Notes"}</h1>
        <Show when={props.pane}>{(pane) => (
          <WidgetMenu head={pane().head}>
            <DropdownMenuRadioGroup value={view()} onChange={(v: string) => chooseView(v as NotesView)}>
              <DropdownMenuRadioItem value="gallery" closeOnSelect><LayoutGrid size={16} aria-hidden="true" />Gallery</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="list" closeOnSelect><List size={16} aria-hidden="true" />List</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
          </WidgetMenu>
        )}</Show>
        <div class="actions">
          <Show when={!phone() && !props.pane}>
            <Segmented class="icon-segment notes-view" label="Show notes as" value={view()} onChange={chooseView} options={[
              ["gallery", <LayoutGrid size={16} aria-hidden="true" />, "Gallery view"],
              ["list", <List size={16} aria-hidden="true" />, "List view"]
            ]} />
          </Show>
          <OverflowMenu actions={[
            ...(phone() && !props.pane ? [viewAction()] : []),
            { label: "Today's note", icon: NotebookPen, title: "Open today's daily note", run: () => props.nav.daily() },
            { label: "New note", icon: Plus, primary: true, run: newNote, options: [
              { label: "New note", icon: FilePlus, run: newNote },
              { label: "New canvas", icon: LayoutDashboard, run: () => props.nav.page(props.store.createPage("Canvas", "", into(), "canvas").id) },
              { label: "New note from template", icon: LayoutTemplate, run: () => newFromTemplate(props.store, props.nav) },
              { label: "New folder", icon: FolderPlus, run: () => create("folder") },
              { label: "New section", icon: Rows3, run: () => create("section") }
            ] }
          ]} />
        </div>
      </header>
      <Show when={view() === "gallery"} fallback={<PageTree store={props.store} nav={props.nav} detail register={(h) => (tree = h)} />}>
        <Show when={folder()}>{(id) => <FolderCrumbs store={props.store} folderId={id()} />}</Show>
        <NoteGallery store={props.store} folderId={folder()} />
      </Show>
      <Show when={view() === "list" && store().archivedPages.length}>
        <section class="section">
          <h2>
            <Button size="sm" variant="ghost" class="-ml-2 text-inherit" aria-expanded={showArchived() ? "true" : "false"} aria-controls="archived-notes" onClick={() => setShowArchived(!showArchived())}>
              <ChevronRight size={12} class={showArchived() ? "rotate-90" : ""} aria-hidden="true" />
              Archived <span class="count">{store().archivedPages.length}</span>
            </Button>
          </h2>
          <Show when={showArchived()}>
            <div id="archived-notes">
              <For each={store().archivedPages}>{(p) => (
                <RecordRow class="archived" icon={FileText} glyph={p.icon || undefined} title={noteTitle(p)}>
                  <Button size="sm" variant="ghost" onClick={() => attempt(() => props.store.restorePage(p.id))}>Restore</Button>
                  <Button size="sm" variant="ghost" onClick={() => deleteForever(props.store, p)}>Delete</Button>
                </RecordRow>
              )}</For>
            </div>
          </Show>
        </section>
      </Show>
    </>
  );
}

async function deleteForever(store: Store, page: Page) {
  if (!(await confirm(`Delete ${noteTitle(page)} for good?`, { action: "Delete", danger: true }))) return false;
  return attempt(() => store.deletePage(page.id));
}

// `folderId`: the folder opened in the gallery, from the route pages/<id>.
export interface NotesPane { view: () => NotesView | undefined; setView: (view: NotesView) => void; head: () => HTMLElement | undefined }

export function pagesScreen(store: Store, nav: Nav, folderId?: string, pane?: NotesPane): Screen {
  const [folder, setFolder] = createSignal(folderId ?? null);
  return {
    ...mountScreen(() => <Pages store={store} nav={nav} folderId={folder} {...(pane && { pane })} />, "page wide"),
    show: (route) => {
      const [head, id] = route.split("/");
      if (head !== "pages") return false;
      setFolder(id || null);
      return true;
    }
  };
}

type PageNav = Pick<Nav, "page" | "newPage" | "replace" | "go" | "newTask" | "routine" | "task" | "ai"> & Partial<Pick<Nav, "open" | "openTab" | "widget">>;

const MODES = ["read", "edit", "source"] as const;
type Mode = (typeof MODES)[number];

interface PageHandle {
  shortcut(e: KeyboardEvent): boolean;
  flush(): void;
  commands(): Command[];
  focusBody(): boolean;
}

// Viewer and editor for one page. Edits save a moment after typing stops,
// like Obsidian. Read shows the page, edit formats it in place and source
// shows the Markdown.
interface PageViewProps {
  store: Store;
  nav: PageNav;
  id: string | null;
  initialTitle?: string | undefined;
  // The folder or section a new page is made in.
  parentId?: string | undefined;
  register?: (handle: PageHandle) => void;
}

export function PageView(props: PageViewProps) {
  const store = useStore(props.store);
  const known = () => (props.id ? store().pages.get(store().serverId(props.id)) : undefined);
  // Before the first sync the page list is empty, so a deep link waits for
  // the snapshot before it can say the page is gone.
  const ready = () => !props.id || known() != null;
  return (
    <Show when={ready()} fallback={store().syncedAt
      ? <EmptyState title="This note was archived or deleted." action={<Button size="sm" onClick={() => props.nav.go("pages")}>Back to notes</Button>} />
      : <LoadState retry={() => {}} />}>
      <PageEditor {...props} />
    </Show>
  );
}

// When the note was last edited, beside its actions, with the save
// state written out only while a save is held back or has failed. Editing
// and saving happen on every pause in typing, so they stay in the tooltip.
// `by`: the other member who made that edit, in a shared workspace.
function NoteStatus(props: { edited: string | null | undefined; by?: string | null | undefined; state: string }) {
  const showsState = () => !["", "Saved", "Editing", "Saving"].includes(props.state);
  const by = () => (props.by ? ` by ${props.by}` : "");
  const detail = () => [props.edited && `Edited ${fmtRelative(props.edited, "long")}${by()}`, props.state].filter(Boolean).join(", ");
  return (
    <span class="note-status" title={detail() || undefined}>
      <Show when={showsState()}><span class="save-state">{props.state}</span></Show>
      <Show when={props.edited}>
        {(at) => <><span aria-hidden="true"><Facts of={[fmtRelative(at()), props.by]} /></span><span class="sr-only">Edited {fmtRelative(at(), "long")}{by()}</span></>}
      </Show>
    </span>
  );
}

// The other member who last edited `page`, while the workspace has others.
export function editedByOther(store: Store, page: Page | undefined) {
  const by = page?.edited_by;
  if (!by || !store.me?.account.others?.length || by.id === store.me.user.id) return null;
  return by.name;
}

// Whether the caret is on the last line of the title as it wraps. A textarea
// doesn't tell, so a hidden copy in the same heading is measured.
function onLastLine(field: HTMLTextAreaElement) {
  const { value, selectionStart: at, selectionEnd } = field;
  if (at !== selectionEnd) return false;
  if (at >= value.length) return true;
  const copy = document.createElement("span");
  copy.textContent = value;
  copy.setAttribute("aria-hidden", "true");
  copy.style.cssText = "visibility:hidden;white-space:pre-wrap;overflow-wrap:anywhere";
  field.after(copy);
  const top = (i: number) => {
    const range = document.createRange();
    range.setStart(copy.firstChild!, i);
    range.setEnd(copy.firstChild!, i + 1);
    return range.getBoundingClientRect().top;
  };
  const last = Math.abs(top(at) - top(value.length - 1)) < 2;
  copy.remove();
  return last;
}

function PageEditor(props: PageViewProps) {
  const store = useStore(props.store);
  // A page made on this device keeps its local id in the route; the store
  // maps it to the server's once the create has gone through.
  const [pageId, setPageId] = createSignal(props.id);
  // Files added before the note was first saved, so had no note id.
  const [unplaced, setUnplaced] = createSignal<Upload[]>([]);
  const serverId = () => { const id = pageId(); return id ? store().serverId(id) : null; };
  const page = () => { const id = serverId(); return id ? store().pages.get(id) : undefined; };
  // On e-ink the mode switch is labelled and Writing mode moves into the
  // note's menu; with no hover, an icon alone does not say what it does.
  const [eink, setEink] = createSignal(einkOn());
  onCleanup(onDisplayChange(() => setEink(einkOn())));
  const [mode, setMode] = createSignal<Mode>("edit");
  const inkTarget = () => {
    const id = serverId();
    return handwritingOn() && mode() === "read" && id && !isLocal(id) && page()?.kind !== "canvas" ? { kind: "page" as const, id } : null;
  };
  // What a mouse does on the note in read mode; a pen always writes.
  const [inkTool, setInkTool] = signalPer<MouseTool>(() => inkTarget()?.id ?? null, null);
  createEffect(() => { if (handwritingOn()) void InkSurface.preload(); });
  const [title, setTitle] = createSignal(props.initialTitle || page()?.title || "");
  const [body, setBody] = createSignal(page()?.body || "");
  const [state, setState] = createSignal("");
  // The last save was queued before the keys loaded, so the store holds it
  // only in memory until it is stored sealed or sent.
  const [held, setHeld] = createSignal(false);
  const shownState = () => state() === "Saved" && held() && (store().withheld || store().unsaved) ? "Not kept on this device yet" : state();
  const [blocked, setBlocked] = createSignal("");
  const [loading, setLoading] = createSignal(!!props.id && page()?.body == null);
  const [loadError, setLoadError] = createSignal<string | null>(null);
  // `start` puts the caret at the start of the text.
  let focusEditor: ((start?: boolean) => void) | undefined;
  // The caret and the undo list of each editor while another mode shows.
  const kept: KeptEditors = {};
  let openSuggestion: (() => void) | null = null;
  let disposed = false;
  // Agents' changes to the note (note_marks.tsx), and the report that it is
  // on screen while the member uses it.
  let typedAt = 0;
  const [noteRoot, setNoteRoot] = createSignal<HTMLElement>();
  const [marksSlot, setMarksSlot] = createSignal<HTMLElement>();
  const marks = noteMarks(props.store, () => (page()?.kind === "canvas" ? null : serverId()), () => page()?.updated_at, () => typedAt);
  reportViewing(props.store, serverId, () => { const at = document.activeElement; return !!at && !!noteRoot()?.contains(at); }, () => inHiddenTab(noteRoot()));
  // The agent that edits the note, or did, while its changes can be undone.
  // One started here stays on to say how it ended.
  const [watching, setWatching] = createSignal(false);
  const agentLine = () => { const e = marks.edit(); return !!e && (e.status === "running" || e.made.length > 0 || (watching() && e.held.length > 0)); };
  const agentEdit = () => { const e = marks.edit(); return e && noteRoot() && (agentLine() || e.held.length || watching()) ? e : null; };
  let timer: ReturnType<typeof setTimeout> | undefined;
  let saving: Promise<unknown> | null = null;
  let dirty = false;
  // The base of a save still waiting on its key check, and the newest save.
  let checking: { body: string | undefined } | null = null;
  let run = 0;
  // The body the editor last took from the store or handed to it.
  let shown: string | undefined = page()?.body ?? undefined;
  // The body the unsaved edit started from. A body from elsewhere that
  // arrives while editing is not shown, so it must not become the base.
  let base: { body: string | undefined } | null = null;
  // Whether this editor made the page, so leaving it blank throws it away.
  let created = false;
  // The workspace this editor opened in. Its draft was queued there as the
  // workspace was left; written after, it would land in the next one.
  const generation = props.store.generation;
  const account = props.store.accountId ?? "";
  const moved = () => props.store.generation !== generation;
  const blank = () => !body().trim() && ["", "untitled"].includes(title().trim().toLowerCase());
  const titleText = (t: string | null | undefined) => t?.trim() || "Untitled";
  const typedTitle = () => titleText(title());
  // The title the server has, as far as this editor knows.
  let savedTitle = titleText(page()?.title);
  // While the AI proposes an edit, its diff stands in for the text.
  const proposed = () => { const id = serverId(); return !!id && store().ai.proposals.some((a) => a.tool === "notes_update" && a.arguments.id === id); };

  // A body changed elsewhere (the workspace folder, another device) replaces
  // the one shown, unless there is an unsaved local edit.
  // With one, the edit's lines and the new ones are put together, unless both
  // changed the same line: then the save settles it (outbox.ts).
  let takes: TakesText | null = null;
  let taking: ReturnType<typeof setTimeout> | undefined;
  function takeLatest() {
    clearTimeout(taking);
    const latest = page()?.body;
    if (disposed || latest == null || latest === body() || state() === "Not saved" || saving) return;
    const from = state() === "Editing" ? base?.body : undefined;
    if (state() === "Editing" && (from == null || latest === from || page()?.kind === "canvas")) return;
    let next: string | null = latest;
    if (from != null) {
      // The source editor writes every line break as \n.
      const plain = (text: string) => (body().includes("\r") ? text : text.replace(/\r\n/g, "\n"));
      next = mergeLines(plain(from), body(), plain(latest));
      if (next == null) return;
    }
    if (takes && !takes.ready(next)) { taking = setTimeout(takeLatest, 300); return; }
    if (from != null) base = { body: latest };
    shown = latest;
    if (next !== body()) setBody(next);
  }
  createEffect(on(() => page()?.body, takeLatest, { defer: true }));

  // The editor hides behind the diff, so an edit in progress is saved first.
  createEffect(on(proposed, (now) => { if (now) flush(); }, { defer: true }));

  // Sections the note repeats, as "December so far" twice from two workflow
  // runs. Read a moment after typing stops, as merging is not offered mid-word.
  const canMerge = () => !page()?.locked && !waitingForKeys() && !proposed() && page()?.kind !== "canvas";
  const tidied = (text: string) => tidiedNow(text, props.store.logContext(title()));
  const [repeats, setRepeats] = createSignal(false);
  createEffect(on(body, (text) => {
    if (page()?.kind === "canvas") return;
    let live = true;
    const wait = setTimeout(() => void wasmReady.then(() => { if (live) setRepeats((tidied(text)?.merged ?? 0) > 0); }), 500);
    onCleanup(() => { live = false; clearTimeout(wait); });
  }));
  const [merging, setMerging] = createSignal<{ before: string; tidied: Tidied } | null>(null);
  function previewMerge() {
    flush();
    const next = tidied(body());
    if (next?.merged) setMerging({ before: body(), tidied: next });
  }
  // Markdown as the Reader draws it, for the preview's blocks.
  function rendered(markdown: string) {
    const target = store().linkResolver();
    return render(markdown, { exists: (t: string) => target(t) != null, attachment: store().attachments.lookup });
  }
  // The body shown here, or saved to the note when it is no longer open.
  function putBody(id: string | null, text: string) {
    if (!disposed && serverId() === id) { setBody(text); changed(); }
    else if (id) void attempt(() => props.store.updatePage(id, { body: text }));
  }
  function merge() {
    const m = merging();
    setMerging(null);
    if (!m) return;
    // Text that arrived from elsewhere while the preview was open.
    const next = body() === m.before ? m.tidied : tidied(body());
    if (!next?.merged) return;
    const id = serverId(), before = body();
    putBody(id, next.body);
    setRepeats(false);
    undoNote("Merged repeated sections", () => putBody(id, before), () => putBody(id, next.body));
  }

  // The editor stays hidden until the text has arrived: an editor opened on
  // a failed load would show an empty note, and typing in it would replace
  // the real text.
  async function load() {
    setLoadError(null);
    try {
      const loaded = await props.store.loadPage(props.id!);
      // Already shown from this device's copy; the body effect above takes
      // the server's text if no edit has started.
      if (!loading()) return;
      setTitle(loaded.title);
      savedTitle = titleText(loaded.title);
      shown = loaded.body ?? undefined;
      setBody(loaded.body || "");
      setLoading(false);
    } catch (e) {
      if (loading()) setLoadError((e as Error)?.message || "This note could not be loaded.");
    }
  }

  // A copy on this device that opens while the server is still asked (one
  // the snapshot kept sealed, once the keys load) is shown at once.
  createEffect(() => {
    const p = page();
    if (!loading() || p?.body == null || p.locked) return;
    setTitle(p.title);
    savedTitle = titleText(p.title);
    shown = p.body;
    setBody(p.body);
    setLoading(false);
  });

  // An existing note with nothing written in it opens ready to type, as a
  // new one does, when a tap or a key opened it (not a restored tab).
  let titleField: HTMLTextAreaElement | undefined;
  function focusIfEmpty() {
    const p = page();
    if (!props.id || !p || mode() === "read" || p.locked || p.kind === "canvas" || waitingForKeys() || withoutFrontmatter(body()).trim()) return;
    if (!(navigator.userActivation?.isActive ?? true)) return;
    if (!title().trim() && titleField) { titleField.autofocus = true; titleField.focus(); }
    else { focusPending = true; focusWhenReady(); }
  }
  function focusTitle() {
    if (!titleField) return;
    titleField.focus();
    titleField.setSelectionRange(titleField.value.length, titleField.value.length);
  }

  onMount(async () => {
    if (loading()) await load();
    if (props.initialTitle) changed();
    focusIfEmpty();
  });

  // A rename from elsewhere shows here unless the title field has its own
  // unsaved edit. Saves send the title only when it differs from this one.
  createEffect(on(() => page()?.title, (next) => {
    if (next == null) return;
    if (typedTitle() === savedTitle) setTitle(next);
    savedTitle = titleText(next);
  }, { defer: true }));

  // One request at a time: typing during a save marks the draft dirty and
  // the save runs again when the first one settles, so a new page is never
  // created twice.
  // `leaving`: the window is closing, so the write has to queue before the
  // first await.
  function save(leaving = false) {
    clearTimeout(timer);
    if (moved()) return;
    // Leaving while a save waits on its key check: the check may outlive
    // the workspace, so this save queues the text now and replaces it.
    if (saving && !(leaving && checking)) { dirty = true; return; }
    if (saving) { base = checking; dirty = false; }
    if (!serverId() && blank()) { setState(""); return; }
    const attrs = { title: typedTitle(), body: body() };
    const started = base?.body;
    base = null;
    const changes: Partial<Page> = {};
    if (attrs.title !== savedTitle) changes.title = attrs.title;
    // A locked note's body is unknown here, so it is never sent.
    if (!page()?.locked && (started === undefined || attrs.body !== started)) changes.body = attrs.body;
    if (serverId() && !Object.keys(changes).length) { setState("Saved"); return; }
    setState("Saving");
    const mine = ++run;
    checking = leaving ? null : { body: started };
    saving = (async () => {
      // Text this device cannot seal yet is queued all the same, never kept
      // plain on this device: typed before the keys failed to load, the
      // store holds it in memory, warns, and sends it sealed once they load;
      // typed without this device's key, it is held sealed to the device key
      // and sent once the key arrives. Left in the editor, it would go with
      // the next navigation.
      const problem = leaving ? props.store.writeBlockedNow("pages") : await props.store.writeBlocked("pages");
      if (mine !== run) return;
      checking = null;
      setBlocked(problem ?? "");
      setHeld(!!problem && waitingFor(problem));
      if (moved()) return false;
      return attempt(async () => {
        const id = serverId();
        // Text typed since the save began was typed on the body handed over here.
        const handed = (text: string) => { shown = text; if (base) base = { body: text }; };
        if (id) {
          await props.store.updatePage(id, changes, { base: started });
          if (changes.title) savedTitle = changes.title;
          if (changes.body != null) handed(changes.body);
        } else {
          const made = props.store.createPage(attrs.title, attrs.body, props.parentId ?? null);
          handed(attrs.body);
          savedTitle = attrs.title;
          created = true;
          setPageId(made.id);
          for (const upload of unplaced()) props.store.attachments.place(upload, made.id);
          setUnplaced([]);
          if (!disposed) props.nav.replace(`page/${made.id}`);
        }
      });
    })().then((ok) => {
      if (mine !== run) return;
      saving = null;
      // `base` is set again by a keystroke that arrived during the save.
      setState(!ok ? "Not saved" : base ? "Editing" : "Saved");
      if (dirty) { dirty = false; save(); }
      else if (disposed) discardIfBlank();
      else takeLatest();
    });
  }

  function discardIfBlank() {
    const id = serverId();
    if (created && id && blank() && !moved()) attempt(() => props.store.discardPage(id));
  }

  function changed() {
    typedAt = Date.now();
    base ??= { body: shown };
    setState("Editing");
    clearTimeout(timer);
    timer = setTimeout(save, 800);
  }

  function flush() {
    if (state() === "Editing" || state() === "Not saved" || checking) save(true);
  }

  // An unsaved edit is saved first, so a restored version is not then
  // overwritten by it.
  async function history(id: string) {
    flush();
    await saving;
    openNoteHistory(props.store, id);
  }

  // The first editor mounts after its chunk loads, so a focus asked for
  // before then waits for the editor's ref.
  let focusPending = false;
  function focusWhenReady() {
    if (!focusPending || !focusEditor) return;
    focusPending = false;
    focusEditor();
  }
  function switchTo(next: Mode) {
    if (next !== "read" && page()?.locked) return;
    setMode(next);
    focusPending = next !== "read";
    queueMicrotask(focusWhenReady);
  }
  const edit = () => switchTo("edit");

  // [[links]] to the old title are rewritten when the title edit ends (the
  // field loses focus, Enter, or the note closes), not on each autosave, so
  // linking notes never point at a half-typed title. The linking notes are
  // found before the first save: afterwards the old title no longer leads here.
  type Renaming = { old: string; linking: string[]; all?: Promise<void> };
  let renaming: Renaming | null = null;
  function startRename() {
    const p = page();
    if (renaming || !p || !isNote(p) || p.locked) return;
    const started: Renaming = { old: savedTitle, linking: notesLinking(props.store, p, savedTitle) };
    // Notes still loading may link here too; they are looked through once in.
    if (props.store.notesMissing && props.store.linkTarget(savedTitle)?.id === p.id) {
      started.all = props.store.allNotes().then(() => { started.linking = notesLinking(props.store, p, started.old, true); });
    }
    renaming = started;
  }
  async function finishRename() {
    // A cleared title saves as "Untitled", which is no title to link to.
    if (!renaming || !title().trim()) return;
    if (state() === "Editing" || state() === "Not saved") save();
    while (saving) await saving;
    const from = renaming;
    if (!from || typedTitle() !== savedTitle) return;
    renaming = null;
    const next = savedTitle;
    if (next.toLowerCase() === from.old.toLowerCase()) return;
    await from.all;
    // The open note's own links change in the editor, which saves them.
    const self = serverId();
    const own = !disposed && self && from.linking.includes(self) ? renameLinks(body(), from.old, next) : null;
    if (own != null) {
      setBody(own);
      changed();
    }
    const others = own != null ? from.linking.filter((id) => id !== self) : from.linking;
    const skipped = await rewriteLinks(props.store, others, from.old, next, self ?? undefined);
    if (skipped) notice({ text: skippedLinksNote(skipped, from.old, next) });
  }

  // Writing mode: this note's pane fills the window and everything else,
  // the toolbar included, is hidden until it is turned off.
  const [writing, setWriting] = createSignal(false);
  function toggleWriting() {
    const next = !writing();
    if (next && mode() === "read") switchTo("edit");
    setWriting(next);
    if (next) queueMicrotask(() => focusEditor?.());
    // The button that was just removed may have had the focus.
    else if (mode() !== "read" && document.activeElement === document.body) focusEditor?.();
  }
  createEffect(() => document.documentElement.toggleAttribute("data-writing", writing()));
  onCleanup(() => document.documentElement.removeAttribute("data-writing"));

  // Find in the note, open while `finding` is above 0; it goes up each time
  // it is asked for. A new note's id can come while it is open.
  const [finding, setFinding] = createSignal(0);
  const [finder, setFinder] = createSignal<Finder | null>(null);
  const [prose, setProse] = createSignal<HTMLElement | null>(null);
  const [findCard, setFindCard] = createSignal<typeof import("./note_find")>();
  const loadFind = () => import("./note_find");
  const canFind = () => page()?.kind !== "canvas" && !page()?.locked && !proposed() && !merging();
  onMount(() => {
    const idle = window.requestIdleCallback?.(() => void loadFind().catch(() => {}));
    if (idle) onCleanup(() => window.cancelIdleCallback(idle));
  });
  async function openFind() {
    // Keys typed while the card loads must not go into the note.
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    await attempt(async () => {
      const card = await loadFind();
      if (disposed || !canFind()) return;
      setFindCard(card);
      setFinding(finding() + 1);
    });
  }

  // `file` for an embedded file, which is never a note to make.
  function openWiki(name: string, file = false): void {
    // A note still loading is not one to make.
    if (props.store.notesMissing && !props.store.linkTarget(name)) {
      void props.store.allNotes().then(() => openWiki(name, file));
      return;
    }
    const target = props.store.linkTarget(name);
    if (target) props.nav.page(target.id);
    else if (props.store.attachments.find(name)) openFile(name);
    else if (file) return;
    else if (canvasLinkTitle(name)) props.nav.page(props.store.createPage(canvasLinkTitle(name)!, "", null, "canvas").id);
    else props.nav.newPage(name);
  }

  // A PDF or an image opens in the file viewer, loaded with it; other files download.
  function openFile(name: string) {
    void import("./file_view").then((m) => m.openFile(props.store, name, props.nav));
  }

  function openLink(link: { wiki?: string; href?: string; text?: string; file?: boolean }) {
    if (link.wiki != null) openWiki(link.wiki, !!link.file);
    else if (link.href && parseAnyRef(link.href)) openReference(props.store, props.nav, link.href, link.text || "");
    else if (link.href) void attempt(() => openExternal(link.href!));
  }

  // The copy opens for editing, as on the web.
  async function duplicate() {
    flush();
    await attempt(async () => {
      const copy = await props.store.duplicatePage(serverId()!);
      props.nav.page(copy.id);
    });
  }

  async function archive() {
    flush();
    const id = serverId()!;
    const page = props.store.pages.get(id);
    const options = page ? await confirmArchive(props.store, page) : {};
    if (!options) return;
    if (!(await attempt(() => props.store.archivePage(id, options)))) return;
    props.nav.go("pages");
    if (page && isNoteOrCanvas(page)) undoNote(`Archived ${noteTitle(page)}`, () => props.store.restorePage(id), () => props.store.archivePage(id, options));
  }

  // Whether the server can put an agent's lines in the note and take back each.
  const canEdit = () => { const p = page(); return !!p && isNote(p) && !p.locked && !isLocal(p.id) && marks.edit()?.status !== "running" && !!withoutFrontmatter(body()).trim(); };
  async function editWithAgent(agents: ReferenceMatch[]) {
    const agent = await loadAgent();
    const asked = await agent.askEdit(agents);
    const id = serverId();
    if (!asked || disposed || !id) return;
    await attempt(async () => {
      // The agent reads the note as the server has it.
      flush();
      await saving;
      await props.store.flush();
      await agent.startEdit(props.store, id, asked);
      setWatching(true);
      await marks.load();
    });
  }

  // The canvas as it is on screen, unsaved changes included.
  function exportCanvas(format: "svg" | "png") {
    void attempt(async () => {
      const [{ exportCanvas: save }, { cardPage, isAttachmentPath, baseName }] = await Promise.all([import("../canvas/export"), import("../canvas/cards/resolve")]);
      const canvas = parseCanvas(body()) ?? { nodes: [], edges: [] };
      const store = props.store;
      const missing = (node: FileNode) => !cardPage(store.pages, node) && !(isAttachmentPath(node.file) && store.attachments.lookup(baseName(node.file)));
      if (await save(canvas, title(), format, { missing })) notice({ text: `Exported ${title().trim() || "Canvas"} as ${format.toUpperCase()}` });
    });
  }

  // From the text as typed, saved first.
  async function convertTo(to: RecordKind, mode: ConvertMode) {
    flush();
    const page = props.store.pages.get(serverId()!);
    if (!page || page.locked) return;
    if (await convertRecord(props.store, { kind: "note", page: { ...page, title: title() }, body: body() }, to, mode) && mode === "convert") props.nav.go("pages");
  }

  const characters = createMemo(() => characterCount(body()));
  // Pages with a link to this one, by its title or an alias.
  const backlinks = createMemo(() => {
    const p = store().pages.get(serverId()!) as Page | undefined;
    return p ? (store().backlinksOf(p) as Page[]) : [];
  });

  let openPublish: (() => void) | undefined;
  async function unpublish(p: Page) {
    const options = await confirmUnpublish(props.store, p);
    if (options) await attempt(() => unpublishWithUndo(props.store, p.id, options.confirmTakedown));
  }

  // The toolbar's actions, for the palette. Each shows only where its button does.
  function commands(): Command[] {
    const modes: Command[] = [
      { label: "Read mode", glyph: BookOpen, aliases: ["reader", "view", "preview"], run: () => switchTo("read") },
      { label: "Edit mode", glyph: Pencil, aliases: ["write"], run: () => switchTo("edit") },
      { label: "Markdown source", glyph: FileCode, aliases: ["source mode", "raw"], run: () => switchTo("source") }
    ].filter((_, i) => MODES[i] !== mode());
    modes.push({ label: writing() ? "Leave writing mode" : "Writing mode", glyph: writing() ? Minimize2 : Focus, keys: keysOf("writing"), aliases: ["focus mode", "zen", "distraction free"], run: toggleWriting });
    if (mode() !== "read") modes.push({ label: "Open suggestion at cursor", glyph: CircleDot, keys: "Alt+Enter", aliases: ["suggestion", "dot"], run: () => openSuggestion?.() });
    if (canFind()) modes.push({ label: mode() === "read" ? "Find in note" : "Find and replace", glyph: TextSearch, keys: keysOf("find"), aliases: ["find in note", "search in note", "replace"], run: openFind });
    const p = serverId() ? page() : undefined;
    if (!p) return modes;
    const live = !p.archived_at && p.publication?.live;
    return [
      ...modes,
      ...(!p.archived_at ? [{ label: live ? "Publish settings" : "Publish page", glyph: Globe, aliases: ["share", "web"], run: () => openPublish?.() }] : []),
      ...(live ? [
        { label: "Copy public link", glyph: Link, aliases: ["share", "url"], run: () => copyPublicLink(props.store, p) },
        { label: "Unpublish page", glyph: Globe, aliases: ["take down"], run: () => unpublish(p) }
      ] : []),
      { label: p.favorite ? "Unstar" : "Star", glyph: Star, aliases: ["star", "favourite"], run: () => attempt(() => props.store.favoritePage(p.id)) },
      { label: "Duplicate note", glyph: Copy, aliases: ["copy note", "duplicate page"], run: duplicate },
      ...(props.store.aiEnabled ? [{ label: "Ask about this note", glyph: MessageSquare, aliases: ["ask ai"], run: () => props.store.ai.askAbout(`page:${p.id}`, noteTitle(p)) }] : []),
      { label: "Show graph for this note", glyph: Network, aliases: ["links", "backlinks"], run: () => showGraph(props.store, props.nav, p.id) },
      { label: "Note history", glyph: History, aliases: ["versions", "revisions", "restore version"], run: () => history(p.id) },
      p.template
        ? { label: "Stop using as template", glyph: LayoutTemplate, run: () => setTemplate(props.store, p.id, false) }
        : { label: "Use as template", glyph: LayoutTemplate, aliases: ["make template", "save as template"], run: () => setTemplate(props.store, p.id, true) },
      p.archived_at
        ? { label: "Restore note", glyph: ArchiveRestore, aliases: ["restore page", "unarchive"], run: () => attempt(() => props.store.restorePage(p.id)) }
        : { label: "Archive note", glyph: Archive, aliases: ["delete", "trash", "archive page"], run: archive }
    ];
  }

  props.register?.({
    flush,
    commands,
    focusBody() {
      if (mode() === "read") return false;
      // A note with nothing in it yet starts at its title.
      if (!loading() && titleField && page()?.kind !== "canvas" && !title().trim() && !withoutFrontmatter(body()).trim()) {
        titleField.focus();
        return true;
      }
      // On touch a note with text opens to be read, without the keyboard. One
      // still loading that turns out empty takes the cursor by focusIfEmpty.
      if (props.id && window.matchMedia?.(COARSE).matches && (loading() || withoutFrontmatter(body()).trim())) return false;
      focusPending = true;
      focusWhenReady();
      return true;
    },
    shortcut(e) {
      const asked = noteShortcut(e);
      if (asked === "writing") {
        e.preventDefault();
        toggleWriting();
        return true;
      }
      if (e.key === "Escape" && writing()) {
        e.preventDefault();
        toggleWriting();
        return true;
      }
      // In place of the browser's find, which can't replace and misses the
      // lines source mode has not drawn. Pressed again in the card, the
      // browser's own key opens the browser's; the installed app has none.
      if (asked === "find" && canFind()) {
        if (!inTauri() && keysOf("find") === "Mod+F" && document.activeElement?.closest(".note-find")) return false;
        e.preventDefault();
        void openFind();
        return true;
      }
      if (asked === "mode") {
        e.preventDefault();
        switchTo(MODES[(MODES.indexOf(mode()) + 1) % MODES.length]);
        return true;
      }
      if ((e.ctrlKey || e.metaKey) && e.key === "s") {
        e.preventDefault();
        if (state() === "Editing" || state() === "Not saved") save(); else notice({ text: "Saved" });
        return true;
      }
      return false;
    }
  });
  // Said before anything is typed, and loads the keys the save as the window
  // closes relies on.
  const check = () => {
    if (!page()?.locked) props.store.writeBlocked("pages").then((problem) => { if (!disposed) setBlocked(problem ?? ""); }, () => {});
  };
  check();
  // Keys that could not load for want of the server: the note stays
  // read-only until they do.
  const waitingForKeys = () => waitingFor(blocked());
  const online = () => { if (waitingForKeys()) check(); };
  window.addEventListener("online", online);
  // A server that answered with an error fires no "online"; a sync does.
  createEffect(on(() => store().syncedAt?.getTime(), online, { defer: true }));
  // Text this device could not save exists only in the editor.
  const warnUnsaved = (e: BeforeUnloadEvent) => {
    if (blocked() && state() !== "Saved" && state() !== "") e.preventDefault();
  };
  window.addEventListener("beforeunload", warnUnsaved);
  // Closing or reloading the window runs no cleanup, so an edit still on
  // its timer goes to the outbox, which is kept on this device.
  window.addEventListener("pagehide", flush);
  props.store.addEventListener("save-drafts", flush);
  // Answers `Store.refuseWhileEditing`: a change from elsewhere to this
  // note waits while text typed here is not saved yet.
  const editing = (e: Event) => {
    const probe = e as Event & { id: string; editing: boolean };
    if (probe.id === serverId() && (state() === "Editing" || state() === "Not saved" || saving)) probe.editing = true;
  };
  props.store.addEventListener("editing-note", editing);
  onCleanup(() => {
    window.removeEventListener("pagehide", flush);
    window.removeEventListener("beforeunload", warnUnsaved);
    window.removeEventListener("online", online);
    props.store.removeEventListener("save-drafts", flush);
    props.store.removeEventListener("editing-note", editing);
    disposed = true;
    flush();
    if (!saving) discardIfBlank();
    if (renaming) void finishRename();
  });

  // The More sheet has room for the names beside the icons.
  const modeSwitch = (named = false) => (
    <Segmented
      class="mode"
      icons={!named}
      label="Mode"
      title={keysOf("mode") && `${keyLabel(keysOf("mode")!)} cycles`}
      options={([["read", BookOpen, "Read"], ["edit", Pencil, "Edit"], ["source", FileCode, "Source"]] as const).map(([value, Glyph, name]) => [value, <><Glyph size={16} />{named && <span>{name}</span>}</>, name] as const)}
      value={mode()}
      onChange={switchTo}
    />
  );
  // On a phone the top bar's More holds the mode switch and the note's
  // options, so the note row has neither.
  const phone = useMedia(NARROW);
  // In a compact pane the mode switch, Writing mode, Publish and Star move
  // into the note's ⋯ menu, so the header stays one row over the title.
  const [headEl, setHeadEl] = createSignal<HTMLDivElement>();
  const tile = useTileSize(headEl);
  const folded = () => !phone() && tile() === "compact" && hasOptions();
  // On a phone the line of an agent (note_agent.tsx) takes the place of the
  // note's buttons, which move into its menu, so it stays one row.
  const tight = () => phone() && agentLine();
  // A canvas on a phone can be read and its text cards edited as a list.
  const [canvasList, setCanvasList] = createSignal(false);
  const [optionsAt, setOptionsAt] = createSignal<DOMRect | null>(null);
  const hasOptions = createMemo(() => !!serverId() && !!page() && !page()!.archived_at);

  // Empty properties stay hidden until one is added from the toolbar.
  const [openedProperties, setOpenedProperties] = createSignal<NoteProperty[]>([]);
  const canAddProperty = () => mode() !== "read" && !page()?.locked && !waitingForKeys() && !proposed() && !merging() && page()?.kind !== "canvas";
  const unsetProperties = createMemo(() => {
    const set = properties(body());
    return PROPERTY_KEYS.filter((key) => !set[key]?.trim() && !openedProperties().includes(key));
  });
  // The field to focus once the menu has closed.
  const [focusProperty, setFocusProperty] = createSignal<NoteProperty | null>(null);
  function addProperty(key: NoteProperty) {
    setOpenedProperties([...openedProperties(), key]);
    setFocusProperty(key);
    requestAnimationFrame(() => {
      document.getElementById(`page-${key}`)?.focus();
      setFocusProperty(null);
    });
  }
  createEffect(() => {
    if (!phone()) return;
    const mine: NoteMore = { mode: page()?.kind === "canvas" ? null : modeSwitch(true), openOptions: hasOptions() ? setOptionsAt : undefined };
    setNoteMore(mine);
    onCleanup(() => { if (noteMore() === mine) setNoteMore(null); });
  });

  return (
    <Show when={!loading()} fallback={<LoadState error={loadError()} retry={load} />}>
      <Show when={page()?.kind === "canvas"} fallback={noteLayout()}>{canvasLayout()}</Show>
    </Show>
  );

  function titleInput() {
    // The page's h1 for assistive tech. In a note, data-value is the hidden
    // copy of the title that sets the field's height (app.css).
    return (
      <h1 class="title-heading" data-value={title()}>
      <textarea
        class="title-input"
        dir="auto"
        rows={1}
        maxlength={200}
        value={title()}
        placeholder="Untitled"
        aria-label="Title"
        enterkeyhint="next"
        spellcheck={true}
        readOnly={mode() === "read" || !!page()?.locked || waitingForKeys()}
        autofocus={!props.id}
        ref={(el) => {
          titleField = el;
          // The shell puts focus on the autofocus field once the screen is shown.
          if (!props.id) queueMicrotask(() => el.focus());
        }}
        onInput={(e) => {
          // A title is one line: pasted line breaks become spaces.
          const flat = e.currentTarget.value.replace(/\s*[\r\n]+\s*/g, " ");
          if (flat !== e.currentTarget.value) e.currentTarget.value = flat;
          startRename();
          setTitle(flat);
          changed();
        }}
        onBlur={() => void finishRename()}
        onKeyDown={(e) => {
          if (e.key === "ArrowDown" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && !e.isComposing
            && focusEditor && mode() !== "read" && !page()?.locked && page()?.kind !== "canvas" && onLastLine(e.currentTarget)) {
            e.preventDefault();
            focusEditor(true);
          }
          if (e.key !== "Enter") return;
          e.preventDefault();
          if (page()?.kind === "canvas") e.currentTarget.closest(".canvas-page")?.querySelector<HTMLElement>(".canvas-surface")?.focus();
          else edit();
        }}
      />
      </h1>
    );
  }

  // On a phone the header's path shows as a line of folders over the title.
  function titleBlock() {
    return <>
      <Show when={phone() && serverId()}>{(id) => <PathLine store={props.store} pageId={id()} />}</Show>
      {titleInput()}
    </>;
  }

  function pageActions() {
    return (
        <Show when={serverId() ? page() : undefined}>
          {(p) => (
            <span class="page-actions">
              <Show when={!p().archived_at && inSaved(props.store, p())}><Suspense><SavedTools store={props.store} nav={props.nav} pageId={p().id} /></Suspense></Show>
              <Show when={!p().archived_at}><PublishButton store={props.store} page={p()} register={(open) => (openPublish = open)} /></Show>
              <Show when={!folded() && !tight()}><IconButton size="sm" label="Star" pressed={!!p().favorite} title={p().favorite ? "Unstar" : "Star"} onClick={() => attempt(() => props.store.favoritePage(p().id))}><Star size={16} fill={p().favorite ? "currentColor" : "none"} /></IconButton></Show>
              <Show when={p().archived_at}>
                <IconButton size="sm" label="Restore" onClick={() => attempt(() => props.store.restorePage(p().id))}><ArchiveRestore size={16} /></IconButton>
                <IconButton size="sm" label="Delete" title="Delete for good" onClick={async () => { if (await deleteForever(props.store, p())) props.nav.go("pages"); }}><Trash2 size={16} /></IconButton>
              </Show>
              <Show when={!p().archived_at}><NoteMenu store={props.store} pageId={p().id} onWriting={eink() || folded() || tight() ? toggleWriting : undefined} onPublish={eink() || folded() || tight() ? () => openPublish?.() : undefined} folded={folded() ? { mode: mode(), onMode: switchTo } : undefined} star={folded() || tight() ? { on: !!p().favorite, press: () => attempt(() => props.store.favoritePage(p().id)) } : undefined} hideTrigger={phone()} open={optionsAt() !== null} anchor={optionsAt()} onOpenChange={(open) => { if (!open) setOptionsAt(null); }} title={title()} body={body()} onFind={canFind() ? { label: mode() === "read" ? "Find in note" : "Find and replace", run: () => void openFind() } : undefined} onEdit={canEdit() ? editWithAgent : undefined} onGraph={() => showGraph(props.store, props.nav, p().id)} onHistory={() => history(p().id)} onProperties={(patch) => { setBody(setProperties(body(), patch)); changed(); }} onConvert={p().locked ? undefined : convertTo} onExport={p().kind === "canvas" ? exportCanvas : undefined} /></Show>
            </span>
          )}
        </Show>
    );
  }

  function notices() {
    return (
      <>
      <Show when={page()?.locked}>
        <div class="empty">This note is end-to-end encrypted and this device has no key for it. Approve this device under Settings, Encryption.</div>
      </Show>
      <Show when={blocked() && !page()?.locked && !(serverId() && store().keyWait(serverId()!))}>
        <p class="form-error" role="alert">{blocked()}<Show when={!waitingForKeys()}> <a href="#/settings/encryption">Open settings</a></Show></p>
      </Show>
      <Show when={page()?.draft && !page()?.archived_at && page()}>
        {(p) => <NoteDraft store={props.store} page={p()} onDiscarded={() => props.nav.go("pages")} />}
      </Show>
      <Show when={page() && store().conflictCopiesOf(page()!)[0]}>
        {(copy) => (
          <div class="conflict-notice" role="status">
            <p><b>Conflict copy</b> Another device changed this note at the same time. Its version was kept as “{copy().title}”.</p>
            <Button size="sm" variant="outline" onClick={() => { flush(); props.nav.page(copy().id); }}>Open conflict copy</Button>
          </div>
        )}
      </Show>
      <Show when={page() && store().draftError(page()!.id)}>
        {(reason) => (
          <div class="draft-notice" role="alert">
            <span>Not saved: {reason()}</span>
            <Button size="sm" variant="outline" onClick={async () => { flush(); await saving; void props.store.retryDraft(page()!.id); }}>Try again</Button>
            <Button size="sm" variant="ghost" onClick={() => { props.store.discardDraft(page()!.id); props.nav.go("pages"); }}>Discard</Button>
          </div>
        )}
      </Show>
      <Show when={page() && !store().draftError(page()!.id) && store().keyWait(page()!.id)}>
        {(reason) => (
          <div class="draft-notice" role="status">
            <span>Not saved: {reason()}</span>
            <Show
              when={store().keyLost(page()!.id)}
              fallback={<Button size="sm" variant="outline" onClick={() => props.nav.go("settings/encryption")}>Open settings</Button>}
            >
              <Button size="sm" variant="outline" onClick={() => {
                const id = page()!.id;
                props.store.discardKeyLost(id);
                if (isLocal(id)) props.nav.go("pages");
              }}>Discard edit</Button>
            </Show>
          </div>
        )}
      </Show>
      <Show when={serverId()}>{(id) => <NoteProposal store={props.store} pageId={id()} body={body()} title={title()} reading={mode() === "read"} />}</Show>
      </>
    );
  }

  function uploads() {
    return <UploadSummary store={props.store} uploads={(store(), props.store.attachments.uploads.filter((u) => (u.page == null || pageId() == null ? unplaced().includes(u) : props.store.serverId(u.page) === props.store.serverId(pageId()!))))} />;
  }

  // A canvas fills the pane edge to edge and never scrolls; its title,
  // status and actions float over it, top left and top right.
  function canvasLayout() {
    const readOnly = () => !!page()?.locked || waitingForKeys();
    const onBody = (next: string) => { setBody(next); changed(); };
    return (
      <div class="canvas-page" classList={{ listed: phone() && canvasList() }}>
        <Suspense>
          <Show when={phone() && canvasList()} fallback={
            <CanvasPage store={props.store} nav={props.nav} pageId={page()?.id ?? null} title={title()} body={body()} onBody={onBody} readOnly={readOnly()} ink={(slot) => <CanvasInk slot={slot} />} />
          }>
            <CanvasList store={props.store} nav={props.nav} body={body()} onBody={onBody} readOnly={readOnly()} />
          </Show>
        </Suspense>
        <div class="canvas-head">
          <div class="canvas-pill canvas-title">{titleInput()}<NoteStatus edited={page() && editedAt(page()!)} state={shownState()} /></div>
          <div class="canvas-pill canvas-actions">
            <Show when={phone()}>
              <IconButton size="sm" label={canvasList() ? "Show as canvas" : "Show as list"} pressed={canvasList()} onClick={() => setCanvasList(!canvasList())}><Rows3 size={16} /></IconButton>
            </Show>
            <Show when={page()}>{(p) => <CanvasLinked store={props.store} nav={props.nav} pageId={p().id} backlinks={backlinks()} phone={phone()} />}</Show>
            {/* The ask entry, in place of the round button that floated over the zoom control. */}
            <Show when={store().aiEnabled && props.nav.ai}>{(ai) => (
              <IconButton size="sm" label="Ask AI" title={withKeys("Ask AI", "ask")} onClick={() => ai()()}><MessageSquare size={16} /></IconButton>
            )}</Show>
            {pageActions()}
          </div>
          <div class="canvas-notices">{notices()}{uploads()}</div>
        </div>
      </div>
    );
  }

  function noteLayout() {
    return (
      <>
      <Show when={writing()}>
        <button type="button" class="writing-exit" aria-label="Leave writing mode" title="Leave writing mode (Esc)" onClick={toggleWriting}><Minimize2 size={16} /></button>
      </Show>
      <Show when={finding() > 0 && canFind() && headEl()}>
        <Dynamic component={findCard()!.NoteFind} finder={finder()} prose={prose()} head={headEl()!} opened={finding()} onClose={() => setFinding(0)} />
      </Show>
      <div class="note-head" ref={(el) => { setHeadEl(el); queueMicrotask(() => setNoteRoot(el.parentElement ?? undefined)); }}>
      <div class="toolbar" classList={{ folded: folded() || tight() }}>
        <span class="toolbar-start">
          <Show when={agentEdit()}>{(edit) => (
            <Suspense><NoteAgent store={props.store} pageId={serverId()!} edit={edit()} body={body} root={noteRoot()!} takes={() => takes} reload={marks.load}
              saved={() => state() !== "Editing" && state() !== "Not saved" && !saving && !props.store.pending} /></Suspense>
          )}</Show>
          <Show when={!agentLine() || !["", "Saved", "Editing", "Saving"].includes(shownState())}><NoteStatus edited={agentLine() ? null : page() && editedAt(page()!)} by={editedByOther(store(), page())} state={shownState()} /></Show>
          <Show when={repeats() && canMerge() && !merging()}>
            <Button variant="link" size="sm" class="merge-link" onClick={previewMerge}>{phone() || folded() ? "Merge repeats" : "Merge repeated sections"}</Button>
          </Show>
          <Show when={page()?.template}><span title="New notes can start from this one">Template</span></Show>
        </span>
        <Show when={canAddProperty() && unsetProperties().length}>
          <DropdownMenu>
            <DropdownMenuTrigger as="button" type="button" class={`${buttonVariants({ variant: "ghost", size: "sm" })} add-property`} aria-label="Add property" title="Add property"><Plus size={16} /><span class="add-property-label">Add property</span></DropdownMenuTrigger>
            <DropdownMenuContent onCloseAutoFocus={(e: Event) => { if (focusProperty()) e.preventDefault(); }}>
              <For each={unsetProperties()}>
                {(key) => { const [label, Icon] = PROPERTY_MENU[key]; return <DropdownMenuItem onSelect={() => addProperty(key)}><Icon size={16} />{label}</DropdownMenuItem>; }}
              </For>
            </DropdownMenuContent>
          </DropdownMenu>
        </Show>
        <span class="marks-slot" ref={setMarksSlot} />
        <Show when={inkTarget()}>
          <IconButton size="sm" class="ink-toggle" label="Pen" pressed={!!inkTool()} onClick={() => setInkTool(inkTool() ? null : "pen")}><PenTool size={16} /></IconButton>
        </Show>
        <Show when={!phone() && !folded()}>{modeSwitch(eink())}</Show>
        <Show when={!eink() && !folded() && !tight()}>
          <IconButton size="sm" class="writing-toggle" label="Writing mode" title={withKeys("Writing mode", "writing")} onClick={toggleWriting}><Focus size={16} /></IconButton>
        </Show>
        {pageActions()}
      </div>
      {titleBlock()}
      </div>
      {notices()}
      <Show when={merging()}>{(m) => <MergePreview before={m().before} tidied={m().tidied} bottom={phone()} render={mode() === "source" ? undefined : rendered} onCancel={() => { focusPending = mode() !== "read"; setMerging(null); }} onMerge={() => { focusPending = mode() !== "read"; merge(); }} />}</Show>
      <Show when={!proposed() && !merging()}><Show
        when={mode() !== "read" && !page()?.locked && !waitingForKeys()}
        fallback={
          <Reader store={props.store} nav={props.nav} pageId={serverId()} body={body()} proseRef={setProse} onEdit={edit} openLink={openLink} openFile={openFile} ink={inkTarget() ? { target: inkTarget()!, tool: inkTool, setTool: setInkTool } : null} />
        }
      >
        <Editor
          store={props.store}
          nav={props.nav}
          title={title()}
          pageId={serverId()}
          noteId={pageId()}
          account={account}
          onUnplaced={(upload) => setUnplaced((list) => [...list, upload])}
          source={mode() === "source"}
          body={body()}
          onBody={(next) => { setBody(next); changed(); }}
          onOpen={openLink}
          opened={openedProperties()}
          kept={kept}
          onTop={focusTitle}
          ref={(focus) => { focusEditor = focus; focusWhenReady(); }}
          findRef={setFinder}
          suggestRef={(open) => { openSuggestion = open; }}
          takeRef={(next) => { takes = next; }}
          onAsked={() => void marks.load()}
        />
      </Show></Show>
      <Show when={!proposed() && !merging() && marks.page() && noteRoot() && serverId()}>
        <Suspense>
          <NoteMarks store={props.store} pageId={serverId()!} page={marks.page()!} texts={marks.texts()} body={body()} root={noteRoot()!} slot={marksSlot()}
            watching={watching()} loadTexts={marks.loadTexts} onSeen={marks.seen} onChanged={() => void marks.load()} />
        </Suspense>
      </Show>
      {uploads()}
      <Show when={page()}>{(p) => (
        <>
          <LinkedRecords store={props.store} nav={props.nav} pageId={p().id} />
          <NoteLinks store={props.store} nav={props.nav} pageId={p().id} />
        </>
      )}</Show>
      <footer class="doc-status">
        <span>{wordCount(body())} {wordCount(body()) === 1 ? "word" : "words"}</span>
        <span>{characters()} {characters() === 1 ? "character" : "characters"}</span>
      </footer>
      <PanePageBar from={headEl} pane=".main, .widget-body" />
      </>
    );
  }
}

// One line under the note for its files on their way up; each embed shows
// its own state.
function UploadSummary(props: { store: Store; uploads: Upload[] }) {
  const failed = () => props.uploads.filter((u) => u.error != null);
  const sending = () => props.uploads.filter((u) => u.error == null);
  const retryable = () => failed().filter((u) => !u.refused);
  return (
    <Show when={failed().length} fallback={<Show when={sending().length}>{(n) => <p class="upload-summary" role="status">{n() === 1 ? `Uploading ${sending()[0].name}` : `Uploading ${n()} files`}{inMemory(props.uploads)}</p>}</Show>}>
      {(n) => (
        <div class="upload-summary failed" role="alert">
          <span>{n() === 1 ? `${failed()[0].name} not uploaded: ${failed()[0].error}` : `${n()} files not uploaded`}{inMemory(props.uploads)}</span>
          <span class="upload-actions">
            <Show when={retryable().length}><Button size="sm" variant="outline" onClick={() => { for (const u of retryable()) props.store.attachments.retry(u.id); }}>Try again</Button></Show>
            <Button size="sm" variant="ghost" onClick={() => { for (const u of failed()) props.store.attachments.discard(u.id); }}>Discard</Button>
          </span>
        </div>
      )}
    </Show>
  );
}

// The note's … menu. On a phone it has no button of its own: More opens it,
// under `anchor`.
// `folded`: the header's mode switch, and `star`: its Star, where they have no room there.
function NoteMenu(props: { store: Store; pageId: string; onWriting?: (() => void) | undefined; onPublish?: (() => void) | undefined; folded?: { mode: Mode; onMode: (mode: Mode) => void } | undefined; star?: { on: boolean; press: () => void } | undefined; title: string; body: string; onFind?: { label: string; run: () => void } | undefined; onEdit?: ((agents: ReferenceMatch[]) => Promise<void>) | undefined; onGraph: () => void; onHistory: () => void; onProperties: (patch: Record<string, string | null>) => void; onConvert?: ((to: RecordKind, mode: ConvertMode) => void) | undefined; onExport?: ((format: "svg" | "png") => void) | undefined; hideTrigger: boolean; open: boolean; anchor: DOMRect | null; onOpenChange: (open: boolean) => void }) {
  const [triggered, setTriggered] = createSignal(false);
  // Values per line live in the frontmatter, so they reach the workspace
  // folder and Obsidian keeps them.
  const spec = () => readValuesSpec(properties(props.body).values);
  const saveSpec = (next: ValuesSpec | null) => props.onProperties({ values: writeValuesSpec(next) });
  const [aiOn, setAiOn] = createSignal(false);
  const [suggesting, setSuggesting] = createSignal(false);
  void Promise.all([aiSuggestionsOn(props.store), suggestionsOn(props.store)]).then(([ai, local]) => {
    setAiOn(ai.on);
    setSuggesting(ai.on || local);
  }, () => {});
  // Where notes are end-to-end encrypted, one line of a change can't be undone.
  const [editors, setEditors] = createSignal<ReferenceMatch[]>([]);
  if (props.store.aiEnabled && props.store.agents.length) void notesSealed(props.store).then(async (sealed) => { if (!sealed) setEditors(await editingAgents(props.store)); }).catch(() => {});
  const pickValues = async (id: string) => {
    if (id === "off") return saveSpec(null);
    if (id !== "custom") return saveSpec({ preset: id, prompt: null, goal: spec()?.goal ?? null });
    const next = await askValuesSpec(spec(), false);
    if (next) saveSpec(next);
  };
  const mode = () => (suggestionSaves(), noteSuggestMode(props.store, props.pageId));
  // What Automatic holds tasks and events back for: the model's reading of
  // the note when it has answered, else the device's. A kind that still
  // suggests them, without applying any, is not a pause. Read when the menu
  // opens, not on every keystroke.
  const pausedFor = () => {
    const model = aiNoteKind(props.pageId);
    if (model) return model;
    const kind = noteContext({ title: props.title, body: props.body, today: workspaceToday() }).kind;
    if (!kind) return null;
    const k: Kind = KINDS[kind];
    return (k.score ?? 0) < QUIET_BELOW ? k.label : null;
  };
  const modeLabel = () => mode() === "auto" ? (pausedFor() ? "Paused" : "Automatic") : mode() === "always" ? "Always" : "Off";
  // The newest decisions this device can read.
  const decisions = noteDecisions(props.store, props.pageId);
  // A person dismissed in another note is hidden here too, so listed when
  // this note names them.
  const people = dismissedElsewhere(props.store);
  const fromOthers = () => {
    const here = new Set(decisions().map((d) => d.id));
    return people().filter((d) => !here.has(d.id) && d.data?.about?.names?.some((n) => namedIn(props.body, n)));
  };
  // A line's value shows on the line; only one turned down is listed.
  const history = () => [...decisions().filter((d) => d.data?.text && (d.kind !== "value" || d.decision === "dismissed")).slice(0, 12), ...fromOthers()];
  const exportAs = (format: "md" | "html" | "pdf") => void attempt(async () => (await import("../exports")).exportNote(props.store, props.pageId, format));
  return (
    <DropdownMenu
      open={props.open || triggered()}
      onOpenChange={(open) => { setTriggered(open && !props.hideTrigger); props.onOpenChange(open); }}
      getAnchorRect={(trigger) => (props.hideTrigger && props.anchor) || trigger?.getBoundingClientRect()}
    >
      <DropdownMenuTrigger as={IconButton} size="sm" label="Note options" hidden={props.hideTrigger}><Ellipsis size={16} /></DropdownMenuTrigger>
      <DropdownMenuContent class="min-w-56">
        <Show when={props.folded}>{(f) => (
          <>
            <DropdownMenuRadioGroup value={f().mode} onChange={(v: string) => f().onMode(v as Mode)}>
              <DropdownMenuRadioItem value="read" closeOnSelect><BookOpen size={16} />Read</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="edit" closeOnSelect><Pencil size={16} />Edit</DropdownMenuRadioItem>
              <DropdownMenuRadioItem value="source" closeOnSelect><FileCode size={16} />Source</DropdownMenuRadioItem>
            </DropdownMenuRadioGroup>
            <DropdownMenuSeparator />
          </>
        )}</Show>
        <Show when={props.store.aiEnabled}>
          <DropdownMenuItem onSelect={() => props.store.ai.askAbout(`page:${props.pageId}`, noteTitle({ title: props.title }))}><MessageSquare size={16} />Ask about this</DropdownMenuItem>
          <Show when={props.onEdit && editors().length}><DropdownMenuItem onSelect={() => void props.onEdit!(editors())}><Bot size={16} />Edit with an agent</DropdownMenuItem></Show>
          <DropdownMenuSeparator />
        </Show>
        <Show when={props.star}>{(s) => <DropdownMenuItem onSelect={s().press}><Star size={16} fill={s().on ? "currentColor" : "none"} />{s().on ? "Unstar" : "Star"}</DropdownMenuItem>}</Show>
        <Show when={props.onFind}>{(f) => <DropdownMenuItem onSelect={f().run}><TextSearch size={16} />{f().label}<Show when={keysOf("find")}>{(keys) => <DropdownMenuShortcut>{keyLabel(keys())}</DropdownMenuShortcut>}</Show></DropdownMenuItem>}</Show>
        <DropdownMenuItem onSelect={props.onGraph}><Network size={16} />Graph</DropdownMenuItem>
        <DropdownMenuItem onSelect={props.onHistory}><History size={16} />History</DropdownMenuItem>
        <Show when={props.onPublish}>{(run) => <DropdownMenuItem onSelect={run()}><Globe size={16} />Publish</DropdownMenuItem>}</Show>
        <Show when={props.onWriting}>{(run) => <DropdownMenuItem onSelect={run()}><Focus size={16} />Writing mode</DropdownMenuItem>}</Show>
        <Show when={watchItem(props.store, { body: props.body })}>{(w) => <DropdownMenuItem onSelect={w().run}><Dynamic component={w().glyph} size={16} />{w().label}</DropdownMenuItem>}</Show>
        <DropdownMenuSeparator />
        <DropdownMenuItem onSelect={() => setTemplate(props.store, props.pageId, !props.store.pages.get(props.pageId)?.template)}>
          <LayoutTemplate size={16} />{props.store.pages.get(props.pageId)?.template ? "Stop using as template" : "Use as template"}
        </DropdownMenuItem>
        <Show when={props.onConvert}>{(onConvert) => <ConvertItems from="note" convert onPick={onConvert()} />}</Show>
        <Show when={!props.store.pages.get(props.pageId)?.locked}>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><Download size={16} /><span class="flex-1">Export</span></DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <Show when={props.onExport} fallback={
                <>
                  <DropdownMenuItem onSelect={() => exportAs("md")}>Markdown</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => exportAs("html")}>HTML</DropdownMenuItem>
                  <Show when={!inTauriMobile()}><DropdownMenuItem onSelect={() => exportAs("pdf")}>PDF</DropdownMenuItem></Show>
                </>
              }>{(onExport) => (
                <>
                  <DropdownMenuItem onSelect={() => onExport()("svg")}><ImageDown size={16} />SVG</DropdownMenuItem>
                  <DropdownMenuItem onSelect={() => onExport()("png")}><ImageDown size={16} />PNG</DropdownMenuItem>
                </>
              )}</Show>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </Show>
        <Show when={suggesting()}>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><CircleDot size={16} /><span class="flex-1">Suggestions</span><span class="pl-4 text-xs text-muted-foreground">{modeLabel()}</span></DropdownMenuSubTrigger>
            <DropdownMenuSubContent class="min-w-48 max-w-72">
              <DropdownMenuRadioGroup value={mode()} onChange={(v: string) => saveNoteSuggestMode(props.store, props.pageId, v === "always" || v === "off" ? v : "auto")}>
                <DropdownMenuRadioItem value="auto">
                  <Show when={mode() === "auto" && pausedFor()} fallback="Automatic">{(kind) => (
                    <span class="flex flex-col">Automatic<span class="text-xs text-muted-foreground">Looks like {kind()}</span></span>
                  )}</Show>
                </DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="always">Always</DropdownMenuRadioItem>
                <DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <Show when={history().length}>
                <DropdownMenuSeparator />
                <DropdownMenuSub>
                  <DropdownMenuSubTrigger>History</DropdownMenuSubTrigger>
                  <DropdownMenuSubContent class="max-w-72">
                    <For each={history()}>{(d) => (
                      <Show
                        when={d.decision === "dismissed"}
                        fallback={<p class="truncate px-2 py-1.5 text-sm"><span class="text-muted-foreground">{VERDICT[d.decision]}</span> {d.data?.text}</p>}
                      >
                        <DropdownMenuItem onSelect={() => forgetDecision(props.store, props.pageId, d)} title="Show this suggestion again">
                          <span class="truncate"><span class="text-muted-foreground">Dismissed</span> {d.data?.text}</span>
                          <DropdownMenuShortcut>Show again</DropdownMenuShortcut>
                        </DropdownMenuItem>
                      </Show>
                    )}</For>
                  </DropdownMenuSubContent>
                </DropdownMenuSub>
              </Show>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </Show>
        <Show when={aiOn()}>
          <DropdownMenuSub>
            <DropdownMenuSubTrigger><Calculator size={16} />Values on each line</DropdownMenuSubTrigger>
            <DropdownMenuSubContent>
              <DropdownMenuRadioGroup value={spec()?.preset ?? "off"} onChange={(v: string) => void pickValues(v)}>
                <DropdownMenuRadioItem value="off">Off</DropdownMenuRadioItem>
                <For each={PRESETS}>{(p) => <DropdownMenuRadioItem value={p.id}>{p.label}</DropdownMenuRadioItem>}</For>
                <DropdownMenuRadioItem value="custom">Custom…</DropdownMenuRadioItem>
              </DropdownMenuRadioGroup>
              <Show when={spec()}>{(s) => (
                <>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem onSelect={() => void askValuesSpec(s(), true).then((next) => next && saveSpec(next))}>
                    {s().goal ? `Goal: ${s().goal}` : "Set a goal…"}
                  </DropdownMenuItem>
                </>
              )}</Show>
            </DropdownMenuSubContent>
          </DropdownMenuSub>
        </Show>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

// Draws a live list where it stands in a note; its code loads with the first.
function listDrawer(host: ListHost) {
  return (el: HTMLElement, list: { text: () => string; leave?: () => void; set?: (text: string) => void }) => {
    let remove = () => {};
    let gone = false;
    const head = document.createElement("div");
    head.className = "live-head";
    head.textContent = listText(list.text())?.heading ?? "";
    el.replaceChildren(head);
    void import("./live_list").then((m) => { if (!gone) remove = m.drawList(el, host, list); }).catch(() => {});
    return () => { gone = true; remove(); };
  };
}

function composerDrawer(host: ListHost): DrawComposer {
  return (el, hooks) => {
    let remove = () => {};
    let gone = false;
    void import("./live_list_composer").then((m) => { if (!gone) remove = m.drawComposer(el, host, hooks); }, (e: Error) => { hooks.cancel(); notice({ kind: "failed", text: e.message || "That didn't work. Try again." }); });
    return () => { gone = true; remove(); };
  };
}

const VERDICT: Record<SuggestionVerdict, string> = { accepted: "Added", dismissed: "Dismissed", auto: "Added automatically", kept: "Kept", undone: "Undone", confirmed: "Value confirmed", typed: "Value changed" };

// Edit and source modes: the frontmatter fields above the editor. Tags,
// category and date live in the frontmatter, so an edit in either place
// shows in the other.
function Editor(props: { store: Store; nav: PageNav; title: string; pageId: string | null; noteId: string | null; account: string; onUnplaced: (upload: Upload) => void; source: boolean; body: string; onBody: (body: string) => void; onOpen: (link: { wiki?: string; href?: string; text?: string; file?: boolean }) => void; opened: NoteProperty[]; kept: KeptEditors; onTop: () => void; ref: (focus: (start?: boolean) => void) => void; suggestRef: (openAtCaret: () => void) => void; findRef: (finder: Finder | null) => void; takeRef: (takes: TakesText | null) => void; onAsked: () => void }) {
  const store = useStore(props.store);
  const linkTarget = createMemo(() => store().linkResolver());
  const host = () => hostFor(props.store);
  // Read several times for every keystroke.
  const fields = createMemo(() => propertyFields(props.body));
  const suggest = suggestSource(props.store, props.nav, {
    account: props.account,
    pageId: () => props.pageId,
    self: () => [props.title, ...fields().aliases],
    anchor: () => noteDay(props.title, fields().date),
    note: () => ({ title: props.title, body: props.body }),
    open: props.onOpen
  });
  const paste: PasteHost = { store: props.store, pageId: () => props.pageId };
  const references: ReferenceSource = {
    claims: () => [...CORE_CLAIMS, ...(props.store.agents.length ? [AGENT_CLAIM] : []), ...(host()?.references() ?? [])],
    find: async (claim, query) => {
      if (claim === AGENT_CLAIM) return agentMatches(props.store, query);
      const h = host();
      const [found, saved] = await Promise.all([
        claim.extensionId === CORE ? coreMatches(props.store, claim.keyword as CoreKind, query, props.pageId) : h ? h.findReferences(claim, query) : [],
        savedName(props.store, claim)
      ]);
      return saved ? found.map((m) => ({ ...m, saved })) : found;
    },
    notes: (query) => matchTitles(props.store.pageList.filter((p) => p.id !== props.pageId), query).map((p) => ({ id: p.id, title: p.title!.trim(), subtitle: null })),
    label: (extensionId, recordId, saved) => referencePill(props.store, extensionId, recordId, saved),
    saved: (extensionId, recordId, saved) => savedPill(props.store, extensionId, recordId, saved),
    resolve: (claim, match, before) => {
      if (claim !== AGENT_CLAIM) return null;
      const { title, taken } = agentTask(before, match.title);
      return assignToAgent(props.store, match, title, props.pageId).then((r) => r && { ...r, taken });
    },
    askable: () => askableAgents(props.store.api),
    ask: (agent, text, words) => {
      const pageId = props.pageId;
      const range = selectedBlocks(props.body, text);
      if (!pageId || isLocal(pageId) || !range) { notice({ kind: "failed", text: "Save the note first, then ask again." }); return; }
      void askInPlace(props.store, agent.id, { id: pageId, title: props.title, body: props.body }, range, words).then((run) => {
        props.onAsked();
        if (!run) return;
        if (run.status !== "done") notice({ kind: "failed", text: run.error || `${agent.title} couldn't answer. Try again.` });
        else if (!run.actions.length) notice({ text: `${agent.title} suggested no changes` });
      }, (e: Error) => notice({ kind: "failed", text: e.message || "That didn't work. Try again." }));
    }
  };
  const attachments: AttachmentSource = {
    add: (file, edit) => {
      const upload = props.store.attachments.add(file, edit, props.noteId);
      if (!props.noteId) props.onUnplaced(upload);
    },
    editing: (edit) => (props.noteId ? props.store.attachments.editing(props.noteId, edit) : () => {}),
    imageUrl: (name) => props.store.attachments.url(name),
    uploadState: (name) => {
      const upload = props.store.attachments.uploading(name);
      return upload && { error: upload.error };
    },
    watch: (fn) => props.store.attachments.watch(fn),
    lookup: props.store.attachments.lookup
  };
  const initial = properties(props.body);
  const [tags, setTags] = createSignal(splitTags(initial.tags || "").join(", "));
  const [category, setCategory] = createSignal(initial.category || "");
  const [date, setDate] = createSignal(initial.date || "");

  // A field stays while the note is open after its value is cleared, so
  // removing the last chip does not take the focused field away.
  const kept = new Set<NoteProperty>();
  const shows = (key: NoteProperty, value: string) => {
    if (value.trim()) kept.add(key);
    return kept.has(key) || props.opened.includes(key);
  };

  function setProps(patch: Record<string, string | string[]>) {
    props.onBody(setProperties(props.body, patch));
  }
  function typed(text: string) {
    const next = properties(text);
    setTags(splitTags(next.tags || "").join(", "));
    setCategory(next.category || "");
    setDate(next.date || "");
    props.onBody(text);
  }
  const listHost: ListHost = { store: props.store, nav: props.nav, pageId: () => props.pageId };
  const liveList = listDrawer(listHost);
  const newList = composerDrawer(listHost);
  // So the question queue does not answer the question again.
  const discardDraft = (hash: string) => {
    const id = props.pageId;
    if (id) void attempt(() => props.store.api.discardAgentQuestion(id, hash));
  };
  // Where a clipped or imported page came from, which the editor shows but
  // does not change.
  const origin = createMemo(() => Object.entries(properties(props.body)).filter(([k, v]) => (k === "source" || k === "clipped") && v.trim()));
  return (
    <>
      <PropertyList store={props.store} entries={origin()} />
      <Show when={shows("tags", tags()) || shows("category", category()) || shows("date", date())}>
        <div class="props-editor">
          <Show when={shows("tags", tags())}><TagsField store={props.store} prefix="page" icon={<Tag />} placeholder="Add tags" value={tags()} onInput={(v) => { setTags(v); setProps({ tags: splitTags(v) }); }} /></Show>
          <Show when={shows("category", category())}><CategoryField store={props.store} prefix="page" icon={<Folder />} placeholder="Category" value={category()} onInput={(v) => { setCategory(v); setProps({ category: v.trim() }); }} /></Show>
          <Show when={shows("date", date())}><DateField prefix="page" icon={<CalendarDays />} placeholder="Date" shown={propDate(date())} value={date()} onInput={(v) => { setDate(v); setProps({ date: v }); }} /></Show>
        </div>
      </Show>
      <ErrorBoundary fallback={(e) => <EditorFailed error={e} body={props.body} />}>
        {/* Until the editor's chunk arrives (a tab restored on reload), the
            text is drawn as the editor will show it. */}
        <Suspense fallback={<Show when={!props.source}>
          <div class="rich-host"><div class="rich prose" innerHTML={render(markedLists(props.body), { exists: (t: string) => linkTarget()(t) != null, attachment: store().attachments.lookup, drawings: true })} ref={(el) => { fitTables(el); showDrawings(el, props.store); }} /></div>
        </Show>}>
          <Show
            when={props.source}
            fallback={<RichEditor store={props.store} body={props.body} onBody={typed} exists={(t) => linkTarget()(t) != null} onOpen={props.onOpen} references={references} suggest={suggest} paste={paste} attachments={attachments} suggestRef={props.suggestRef} ref={props.ref} findRef={props.findRef} onTop={props.onTop} kept={props.kept} takeRef={props.takeRef} onDraftDiscard={discardDraft} liveList={liveList} listComposer={newList} />}
          >
            <SourceEditor body={props.body} onBody={typed} references={references} suggest={suggest} paste={paste} attachments={attachments} suggestRef={props.suggestRef} ref={props.ref} findRef={props.findRef} onTop={props.onTop} kept={props.kept} takeRef={props.takeRef} />
          </Show>
        </Suspense>
      </ErrorBoundary>
    </>
  );
}

const PROPERTY_KEYS = ["tags", "category", "date"] as const;
type NoteProperty = (typeof PROPERTY_KEYS)[number];
const PROPERTY_MENU: Record<NoteProperty, [string, typeof Tag]> = { tags: ["Tags", Tag], category: ["Category", Folder], date: ["Date", CalendarDays] };

const PROPERTY_ICONS: Record<string, [string, () => JSX.Element]> = {
  tags: ["Tags", () => <Tag />],
  category: ["Category", () => <Folder />],
  date: ["Date", () => <CalendarDays />],
  source: ["Source", () => <Link />],
  clipped: ["Clipped", () => <Scissors />]
};

// Frontmatter properties as read-only items, each known key by its icon.
function PropertyList(props: { store: Store; entries: [string, string][] }) {
  const store = useStore(props.store);
  return (
    <Show when={props.entries.length}>
      <dl class="properties">
        <For each={props.entries}>{([k, v]) => {
          const known = PROPERTY_ICONS[k];
          return (
            <div>
              <dt title={known?.[0]}>{known ? <>{known[1]()}<span class="sr-only">{known[0]}</span></> : k}</dt>
              <dd>
                {k === "tags"
                  ? <For each={splitTags(v)}>{(t) => <span class={tagChipClass(store().tagColors[t])} data-tag-menu={t}>{t}</span>}</For>
                  : k === "date" || k === "clipped" ? propDate(v) : k === "source" ? <SourceLink value={v} /> : v}
              </dd>
            </div>
          );
        }}</For>
      </dl>
    </Show>
  );
}

// A web address as its site's name, opening the page; other text as written.
function SourceLink(props: { value: string }) {
  const url = () => props.value.trim().replace(/^["']|["']$/g, "");
  const site = () => {
    try {
      const u = new URL(url());
      return /^https?:$/.test(u.protocol) ? u.host.replace(/^www\./, "") : null;
    } catch {
      return null;
    }
  };
  return (
    <Show when={site()} fallback={url()}>
      {(name) => <a class="property-link" href={url()} title={url()} onClick={(e) => { e.preventDefault(); void attempt(() => openExternal(url())); }}>{name()}</a>}
    </Show>
  );
}

// A frontmatter date as the app shows dates elsewhere; any other text as written.
function propDate(value: string) {
  const ymd = value.trim().replace(/^["']|["']$/g, "").match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!ymd) return value;
  const d = new Date(+ymd[1], +ymd[2] - 1, +ymd[3]);
  return ymd[1] === workspaceToday().slice(0, 4) ? fmtDate(d) : fmtFullDate(d);
}

function Reader(props: { store: Store; nav: PageNav; pageId: string | null; body: string; proseRef: (el: HTMLElement | null) => void; onEdit: () => void; openLink: (link: { wiki?: string; href?: string; text?: string }) => void; openFile: (name: string) => void; ink: { target: Target; tool: () => MouseTool; setTool: (tool: MouseTool) => void } | null }) {
  const store = useStore(props.store);
  const props_ = () => Object.entries(properties(props.body)).filter(([k, v]) => v.trim() && k !== "untrusted");
  // A memo, so that a change elsewhere doesn't draw the note again and stop a
  // video that plays in it.
  const html = createMemo(() => { const target = store().linkResolver(); return render(withSums(markedLists(props.body)), { exists: (t: string) => target(t) != null, attachment: store().attachments.lookup, drawings: true }); });
  const heads = () => outline(props.body) as { level: number; text: string }[];
  let prose: HTMLDivElement | undefined;
  const drawn = (el: HTMLDivElement) => { prose = el; fitTables(el); showDrawings(el, props.store); props.proseRef(el); };
  onCleanup(() => props.proseRef(null));

  function click(e: MouseEvent) {
    const image = (e.target as HTMLElement).closest<HTMLElement>("img[data-attachment]");
    if (image && !image.closest("a")) return props.openFile(image.dataset.attachment!);
    const link = (e.target as HTMLElement).closest("a");
    // Videos, sounds, footnotes and their back links go on to the shell's handler (app_links.ts).
    if (!link || link.dataset.media || /^#fn(ref)?-/.test(link.getAttribute("href") || "")) return;
    // So does a link the browser is to open in a new tab or window. A missing
    // note has no address yet, so it opens here.
    if ((e.ctrlKey || e.metaKey || e.shiftKey) && !inTauri() && link.dataset.wiki != null && props.store.linkTarget(link.dataset.wiki)) return;
    e.preventDefault();
    if (link.dataset.attachment != null) props.openFile(link.dataset.attachment);
    else if (link.dataset.wiki != null) props.openLink({ wiki: link.dataset.wiki });
    else if (link.dataset.ref != null) props.openLink({ href: `aquamarine:${link.dataset.ref}`, text: link.dataset.label ?? link.textContent ?? "" });
    else if (/^(https?|mailto):/.test(link.getAttribute("href") || "")) openExternal(link.href);
  }
  const lists = createMemo(() => listBlocks(props.body.split("\n")).map((list) => list.text));
  const drawer = listDrawer({ store: props.store, nav: props.nav, pageId: () => props.pageId });
  createEffect(on(html, () => {
    for (const el of prose?.querySelectorAll<HTMLElement>(`[data-callout^="${LIST_MARK}"]`) ?? []) {
      const at = Number(el.dataset.callout!.slice(LIST_MARK.length + 1));
      const text = createMemo((before: string) => lists()[at] ?? before, lists()[at] ?? "");
      el.className = "live-list";
      onCleanup(drawer(el, { text }));
    }
  }));
  // The label saved in the note is what other apps show; here a reference
  // shows its record's current name, or that the record cannot be read.
  createEffect(on(() => (store(), html()), () => {
    for (const link of prose?.querySelectorAll<HTMLAnchorElement>("a.ref") || []) {
      const ref = parseAnyRef(`aquamarine:${link.dataset.ref}`);
      const saved = link.dataset.label ??= link.textContent || "";
      if (ref) fillPill(link, savedPill(props.store, ref.extensionId, ref.recordId, saved), saved);
      const shown = ref ? referencePill(props.store, ref.extensionId, ref.recordId, saved) : Promise.resolve(null);
      shown.then((pill) => {
        if (link.isConnected) fillPill(link, pill, saved);
      });
    }
  }));
  function jump(index: number) {
    const heading = prose?.querySelectorAll("h1,h2,h3")[index];
    if (heading) glideTo(heading);
  }
  return (
    <>
      <PropertyList store={props.store} entries={props_()} />
      <Show when={props.body.trim()} fallback={<button type="button" class="empty-body" onClick={props.onEdit}>Empty note</button>}>
        <Show when={props.ink} fallback={<div class="prose" innerHTML={html()} onClick={click} ref={drawn} />}>
          {(ink) => (
            <Suspense fallback={<div class="prose" innerHTML={html()} onClick={click} ref={drawn} />}>
              <InkSurface store={props.store} target={ink().target} tool={ink().tool} setTool={ink().setTool} version={html}>
                <div class="prose" innerHTML={html()} onClick={click} ref={drawn} />
              </InkSurface>
            </Suspense>
          )}
        </Show>
      </Show>
      <Show when={heads().length > 1}>
        <nav class="page-outline">
          <For each={heads()}>{(h, i) => <a href="#" class={`l${h.level}`} onClick={(e) => { e.preventDefault(); jump(i()); }}>{h.text}</a>}</For>
        </nav>
      </Show>
    </>
  );
}

// The tasks, projects and routine steps that link to this page, with a
// button to add a task linked to it. With no tasks only the button shows.
function LinkedRecords(props: { store: Store; nav: PageNav; pageId: string }) {
  const store = useStore(props.store);
  const tasks = createMemo(() => [...store().tasks.values()].filter((t) => t.page_id === props.pageId && !t.parent_id)
    .sort((a, b) => Number(isClosed(a)) - Number(isClosed(b))));
  const projects = createMemo(() => store().projectList.filter((p) => p.page_id === props.pageId));
  const routines = createMemo(() => (store().routineList as Routine[])
    .map((r) => ({ routine: r, steps: (r.steps || []).filter((s) => s.page_id === props.pageId) }))
    .filter((r) => r.steps.length));
  return (
    <section class="linked-records">
      <header>
        <Show when={tasks().length}>{(n) => <h2>Tasks<span class="count">{n()}</span></h2>}</Show>
        <Button size="sm" variant="ghost" onClick={() => props.nav.newTask({ page_id: props.pageId })}><Plus size={16} />Add task</Button>
      </header>
      <PendingTasks store={props.store} bulkKey={`page:${props.pageId}`} where={(t) => t.page_id === props.pageId && !t.parent_id} />
      <For each={tasks()}>{(t) => <TaskRow store={props.store} task={t} showDue />}</For>
      <Show when={projects().length || routines().length}>
        <div class="linked-chips">
          <For each={projects()}>{(p) => (
            <button type="button" class={`chip project c-${p.color || "gray"}`} data-project={p.id}><span class="dot" />{p.name}</button>
          )}</For>
          <For each={routines()}>{(r) => (
            <button type="button" class="chip" onClick={() => props.nav.routine(r.routine.id)} title={r.steps.map((s) => s.name).join(", ")}>
              <RoutineIcon icon={r.routine.icon} /> {r.routine.name}
            </button>
          )}</For>
        </div>
      </Show>
    </section>
  );
}

// A canvas fills its pane, so the tasks, projects and routines linked to it
// and the notes that link to it sit behind one button among its page
// actions: a popover, a sheet on a phone. The count shows only above 0.
function CanvasLinked(props: { store: Store; nav: PageNav; pageId: string; backlinks: Page[]; phone: boolean }) {
  const store = useStore(props.store);
  const [open, setOpen] = createSignal(false);
  const count = createMemo(() => {
    const s = store();
    const tasks = [...s.tasks.values()].filter((t) => t.page_id === props.pageId && !t.parent_id && !isClosed(t)).length;
    const projects = s.projectList.filter((p) => p.page_id === props.pageId).length;
    const routines = (s.routineList as Routine[]).filter((r) => (r.steps || []).some((st) => st.page_id === props.pageId)).length;
    return tasks + projects + routines + props.backlinks.length;
  });
  const label = () => (count() ? `Linked, ${count()}` : "Linked");
  const body = () => (
    <div class="canvas-linked">
      <LinkedRecords store={props.store} nav={props.nav} pageId={props.pageId} />
      <NoteLinks store={props.store} nav={props.nav} pageId={props.pageId} onOpen={() => setOpen(false)} />
    </div>
  );
  const badge = () => (
    <>
      <Link size={16} />
      <Show when={count()}><span class="canvas-count" aria-hidden="true">{count()}</span></Show>
    </>
  );
  return (
    <Show when={props.phone} fallback={
      <Popover open={open()} onOpenChange={setOpen} placement="bottom-end">
        <PopoverTrigger as={IconButton} size="sm" label={label()} title="Linked tasks and notes" class="canvas-linked-button">{badge()}</PopoverTrigger>
        <PopoverContent class="canvas-linked-popover" trapFocus>{body()}</PopoverContent>
      </Popover>
    }>
      <IconButton size="sm" label={label()} title="Linked tasks and notes" class="canvas-linked-button" onClick={() => setOpen(true)}>{badge()}</IconButton>
      <Dialog open={open()} onOpenChange={setOpen}>
        <DialogContent>
          <DialogTitle>Linked</DialogTitle>
          {body()}
        </DialogContent>
      </Dialog>
    </Show>
  );
}

export function pageScreen(store: Store, nav: Nav, id: string | null, initialTitle?: string, parentId?: string): Screen {
  if (id) noteOpened(store, "page", id);
  let handle: PageHandle | undefined;
  const screen = mountScreen(() => <PageView store={store} nav={nav} id={id} initialTitle={initialTitle} parentId={parentId} register={(h) => (handle = h)} />, "doc");
  return { ...screen, shortcut: (e) => handle?.shortcut(e) ?? false, commands: () => handle?.commands() ?? [], focus: () => handle?.focusBody() ?? false };
}
