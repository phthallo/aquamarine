import { createEffect, createSignal, on, onCleanup, onMount, For, Show } from "solid-js";
import { Portal } from "solid-js/web";
import { Bold, Code, Heading1, Heading2, Heading3, Info, Italic, Link, List, ListOrdered, ListTodo, MessageCircle, Plus, Quote, Strikethrough } from "lucide-solid";
import type { EditorView as RichView } from "prosemirror-view";
import type { EditorView as SourceView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { schema, fromMarkdown, noteLinkNode, toMarkdown, type Parsed } from "../editor/markdown_doc";
import { active, createState, createView, insertBlock, markRange, replaceState, runFormat, setLink, KEYS, type Format, type RichOptions, type TableAction } from "../editor/rich";
import { markPulse } from "../editor/pulse";
import { slashAt, slashHint } from "../editor/slash";
import { createSource, syncSource } from "../editor/source";
import { refreshRichSuggestions, refreshSourceSuggestions, richSuggestions, sourceSuggestions } from "../editor/suggest";
import { noteSuggestions, type SuggestSource } from "./note_suggestions";
import { render, splitFrontmatter, type AttachmentLookup } from "../markdown";
import type { NoteEdit } from "../attachments";
import { NodeSelection, TextSelection } from "prosemirror-state";
import { splitBlock } from "prosemirror-commands";
import { parseReference, referenceHref, referenceLabel, referenceMarkdown } from "../references";
import { referencePicker, WIKILINK_CLAIM, type ReferenceSource } from "./reference_picker";
import { CaretMenu, stepIndex } from "./caret_menu";
import { noteLinkMarkdown } from "../note_links";
import { IconButton } from "~/ui/icon-button";
import { COARSE, useMedia } from "~/ui/responsive";
import { noteTitle } from "~/format";
import "prosemirror-view/style/prosemirror.css";

type Open = (link: { wiki?: string; href?: string; text?: string }) => void;

const KEY_LABEL = Object.fromEntries(Object.entries(KEYS).map(([key, format]) => [format, key]));
// A scheme, "www." or a dotted host: what the Link form treats as an address.
const looksLikeAddress = (text: string) => /^([a-z][\w+.-]*:|www\.)|^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(text);
const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";
const isMac = typeof navigator !== "undefined" && /Mac/.test(navigator.platform);
const keyLabel = (key?: string) => key?.replace("Mod", isMac ? "⌘" : "Ctrl").replace("Alt", isMac ? "⌥" : "Alt").replace("Shift", isMac ? "⇧" : "Shift").replace(/-/g, "+");

const BUTTONS: { format: Format; label: string; icon: typeof Bold; key?: string }[][] = [
  [
    { format: "bold", label: "Bold", icon: Bold },
    { format: "italic", label: "Italic", icon: Italic },
    { format: "strike", label: "Strikethrough", icon: Strikethrough },
    { format: "code", label: "Code", icon: Code },
    { format: "link", label: "Link", icon: Link, key: "Mod-Shift-k" }
  ],
  [
    { format: "h1", label: "Heading 1", icon: Heading1 },
    { format: "h2", label: "Heading 2", icon: Heading2 },
    { format: "h3", label: "Heading 3", icon: Heading3 }
  ],
  [
    { format: "bullet", label: "Bulleted list", icon: List },
    { format: "ordered", label: "Numbered list", icon: ListOrdered },
    { format: "task", label: "Task list", icon: ListTodo },
    { format: "quote", label: "Quote", icon: Quote },
    { format: "callout", label: "Callout", icon: Info }
  ]
];
const BY_FORMAT = new Map(BUTTONS.flat().map((b) => [b.format, b]));
// The toolbar docked above the on-screen keyboard: fewer items, in reach.
const DOCKED = [["bold", "italic", "strike", "link"], ["task", "bullet", "h2"]].map((group) => group.map((f) => BY_FORMAT.get(f as Format)!));

// A row of the insert menu; `trigger` is what a "Link to" row types, shown
// at the row's end.
interface InsertItem { label: string; trigger?: string; run: (v: RichView) => void }

const CORE = WIKILINK_CLAIM.extensionId;
const CORE_LABELS: Record<string, string> = { task: "Task", event: "Event" };

// "Link to" rows: a note `[[`, then each claim's prefix or keyword, which
// opens the record picker as if typed.
function linkTriggers(source: ReferenceSource): InsertItem[] {
  const rows: [string, string][] = source.notes ? [["Note", WIKILINK_CLAIM.prefix]] : [];
  for (const claim of source.claims()) {
    const trigger = claim.prefix || (claim.keyword ? `${claim.keyword}:` : "");
    if (!trigger || rows.some(([, t]) => t === trigger) || (claim.extensionId === CORE && !CORE_LABELS[claim.keyword ?? ""])) continue;
    rows.push([claim.extensionId === CORE ? CORE_LABELS[claim.keyword!]! : claim.extensionName, trigger]);
  }
  return rows.map(([label, trigger]) => ({ label, trigger, run: (v) => v.dispatch(v.state.tr.insertText(trigger).scrollIntoView()) }));
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let at = el.parentElement; at; at = at.parentElement) {
    if (/auto|scroll/.test(getComputedStyle(at).overflowY) && at.scrollHeight > at.clientHeight) return at;
  }
  return null;
}

// Edit mode: the page formatted as it reads, edited in place. The
// frontmatter is not part of the editor; the property fields above edit it.
// Files pasted or dropped into a note, and the images it embeds.
export interface AttachmentSource {
  add(file: File, edit: NoteEdit): void;
  // Marks `edit` as the editor open on the note until the returned
  // function is called.
  editing(edit: NoteEdit): () => void;
  imageUrl(name: string): Promise<string | null>;
  uploadState: RichOptions["uploadState"];
  // Calls `fn` when the files change; returns the unwatch.
  watch(fn: () => void): () => void;
  lookup: AttachmentLookup;
}

export function RichEditor(props: { body: string; onBody: (body: string) => void; exists: (title: string) => boolean; onOpen: Open; references?: ReferenceSource | null; suggest?: SuggestSource | null; attachments?: AttachmentSource | null; suggestRef?: (openAtCaret: () => void) => void; ref?: (focus: () => void) => void }) {
  let host!: HTMLDivElement;
  let view: RichView | undefined;
  let parsed: Parsed;
  let [front, rest] = splitFrontmatter(props.body);
  const [menu, setMenu] = createSignal<{ top: number; left: number } | null>(null);
  const [linking, setLinking] = createSignal<string | null>(null);
  // The selected words while the toolbar asks about them.
  const [asking, setAsking] = createSignal<string | null>(null);
  let askInput: HTMLInputElement | undefined;
  const [tick, setTick] = createSignal(0);
  const [showKeys, setShowKeys] = createSignal(false);
  let menuEl: HTMLDivElement | undefined;
  let linkInput: HTMLInputElement | undefined;
  // Touch screens get the toolbar docked above the keyboard while the
  // editor or the toolbar has focus, clear of the system's text menu.
  const coarse = useMedia(COARSE);
  const [focused, setFocused] = createSignal(false);
  const docked = () => coarse() && focused();

  const suggestions = noteSuggestions(() => props.suggest ?? null, {
    link(from, to, link) {
      if (!view) return;
      const { tr } = view.state;
      if (link.kind === "wikilink") tr.replaceWith(from, to, schema.nodes.wikilink.create({ raw: link.markdown }));
      else if (link.kind === "notelink") tr.replaceWith(from, to, schema.text(link.text, [schema.marks.link.create({ href: link.href })]));
      else if (link.kind === "reference") tr.replaceWith(from, to, schema.nodes.reference.create({ raw: link.markdown, href: link.href, label: link.label }));
      else tr.insertText(link.markdown, from, to);
      view.dispatch(markPulse(tr).scrollIntoView());
    },
    unlink(markdown, text) {
      if (!view) return;
      let at: number | null = null;
      let size = 0;
      // A Markdown link is held as its words with a link mark.
      const href = /\]\(([^)]*)\)$/.exec(markdown)?.[1];
      view.state.doc.descendants((node, pos) => {
        if (at != null) return false;
        if ((node.type === schema.nodes.wikilink || node.type === schema.nodes.reference) && node.attrs.raw === markdown) { at = pos; size = node.nodeSize; return false; }
        if (href && node.isText && node.marks.some((m) => m.type === schema.marks.link && m.attrs.href === href)) { at = pos; size = node.nodeSize; return false; }
        if (node.isText && node.text!.includes(markdown)) { at = pos + node.text!.indexOf(markdown); size = markdown.length; }
        return true;
      });
      if (at != null) view.dispatch(markPulse(view.state.tr.insertText(text, at, at + size)));
    },
    relink(markdown, link) {
      if (!view || link.kind !== "reference") return;
      const tr = view.state.tr;
      view.state.doc.descendants((node, pos) => {
        if (node.type === schema.nodes.reference && node.attrs.raw === markdown) tr.setNodeMarkup(pos, undefined, { ...node.attrs, raw: link.markdown, href: link.href });
      });
      if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
    },
    text: (from, to) => {
      try { return view!.state.doc.textBetween(from, to, undefined, "￼"); } catch { return ""; }
    },
    caret: () => view?.state.selection.head ?? null,
    anchor: (pos) => {
      try {
        const c = view!.coordsAtPos(pos);
        return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
      } catch {
        return view!.dom.getBoundingClientRect();
      }
    },
    focus: () => view?.focus(),
    refresh: () => { if (view) refreshRichSuggestions(view); },
    composing: () => view?.composing ?? false,
    focused: () => view?.hasFocus() ?? false,
    host: () => view?.dom.closest<HTMLElement>(".doc") ?? null,
    find: (text) => {
      const needle = firstLine(text);
      if (!view || !needle) return null;
      let at: number | null = null;
      view.state.doc.descendants((node, pos) => {
        if (at != null) return false;
        if (!node.isTextblock) return true;
        const i = node.textBetween(0, node.content.size, undefined, "￼").indexOf(needle);
        if (i >= 0) at = pos + 1 + i;
        return false;
      });
      return at;
    },
    end: () => Math.max(0, (view?.state.doc.content.size ?? 1) - 1)
  });

  props.suggestRef?.(suggestions.openAtCaret);
  const options = { placeholder: "Start writing", exists: (title: string) => props.exists(title), plugins: [richSuggestions(suggestions.hooks), slashHint({ shown: () => !coarse(), onOpen: (from) => { if (view) openInsert(view, from); } })] };

  const picker = referencePicker(() => props.references ?? null, (from, to, claim, match) => {
    if (!view) return;
    if (claim === WIKILINK_CLAIM) {
      view.dispatch(markPulse(view.state.tr.replaceWith(from, to, noteLinkNode(match.title))).scrollIntoView());
      view.focus();
      return;
    }
    const label = referenceLabel(claim.prefix, match.saved ?? match.title);
    const raw = referenceMarkdown(claim.prefix, match.saved ?? match.title, claim.extensionId, match.id);
    const tr = view.state.tr.replaceWith(from, to, schema.nodes.reference.create({ raw, href: referenceHref(claim.extensionId, match.id), label }));
    view.dispatch(markPulse(tr.insertText(" ", tr.mapping.map(to))).scrollIntoView());
    view.focus();
  });

  // The text of the block up to the cursor, outside code and links.
  function typed(v: RichView) {
    const { selection } = v.state;
    const $from = selection.$from;
    const marks = [...$from.marks(), ...($from.nodeBefore?.marks || [])];
    if (!selection.empty || !v.hasFocus() || !$from.parent.isTextblock || $from.parent.type.spec.code || marks.some((m) => m.type === schema.marks.link || m.type === schema.marks.code)) return null;
    return {
      before: $from.parent.textBetween(0, $from.parentOffset, undefined, "￼"),
      from: (length: number) => selection.from - length,
      to: selection.from,
      coords: (pos: number) => v.coordsAtPos(pos)
    };
  }

  function place(v: RichView) {
    picker.update(typed(v));
    if (coarse()) {
      setTick((n) => n + 1);
      if (docked()) requestAnimationFrame(() => clearCaret(v));
      return;
    }
    const sel = v.state.selection;
    const node = v.state.doc.nodeAt(sel.from);
    // A selected image has no text to format.
    const embed = sel instanceof NodeSelection && node?.type === schema.nodes.wikilink && String(node.attrs.raw).startsWith("!");
    const idle = sel.empty || !v.hasFocus() || node?.type === schema.nodes.raw || embed;
    if (linking() == null && asking() == null && idle) { setMenu(null); return; }
    const start = v.coordsAtPos(sel.from);
    const end = v.coordsAtPos(sel.to);
    const width = menuEl?.offsetWidth || 360;
    const left = Math.max(8, Math.min(window.innerWidth - width - 8, (start.left + end.left) / 2 - width / 2));
    // Above the selection when it fits under the note's header (its title
    // and toolbar) and the top of what scrolls, else below it.
    const header = v.dom.closest(".doc")?.querySelector(":scope > .toolbar")?.getBoundingClientRect().bottom ?? 0;
    const pane = scrollParent(v.dom)?.getBoundingClientRect().top ?? 0;
    const top = start.top - 44 >= Math.max(header, pane, 8) ? start.top - 44 : end.bottom + 8;
    setMenu({ top, left });
    setTick((n) => n + 1);
  }

  // Scrolls the caret above the docked toolbar when it would sit under it.
  function clearCaret(v: RichView) {
    if (!menuEl || !v.hasFocus()) return;
    let caret: { bottom: number };
    try { caret = v.coordsAtPos(v.state.selection.head); } catch { return; }
    const over = caret.bottom + 8 - menuEl.getBoundingClientRect().top;
    if (over <= 0) return;
    const parent = scrollParent(v.dom);
    if (parent) parent.scrollTop += over;
    else window.scrollBy(0, over);
  }

  // Starts a [[link]]: the note picker opens on the typed brackets.
  function startWikilink(v: RichView) {
    v.dispatch(v.state.tr.insertText("[[").scrollIntoView());
    v.focus();
  }

  // The Link form offers notes matching what is typed, then the typed text
  // as an address when it looks like one, chosen first in that case.
  const [linkTyped, setLinkTyped] = createSignal("");
  const [linkIndex, setLinkIndex] = createSignal(0);
  const linkNotes = () => props.references?.notes?.(linkTyped().trim()) ?? [];
  const linkAddress = () => {
    const typed = linkTyped().trim();
    if (!looksLikeAddress(typed)) return null;
    return /^[a-z][\w+.-]*:/i.test(typed) ? typed : `https://${typed}`;
  };
  function typeLink(text: string) {
    setLinkTyped(text);
    setLinkIndex(looksLikeAddress(text.trim()) ? linkNotes().length : 0);
  }
  const linkRows = () => linkNotes().length + (linkAddress() ? 1 : 0);

  function pickLink(i: number) {
    const note = linkNotes()[i];
    const address = linkAddress();
    if (note) applyNote(note.title);
    else if (address) applyLink(address);
    // An empty field removes the link the cursor is in.
    else if (!linkTyped().trim()) applyLink("");
  }

  // The selected text, or the link the cursor is in, as a link to `title`.
  function applyNote(title: string) {
    if (!view) return;
    const { state } = view;
    const range = state.selection.empty ? markRange(state, schema.marks.link) : null;
    const from = range?.from ?? state.selection.from;
    const to = range?.to ?? state.selection.to;
    const text = state.doc.textBetween(from, to, " ", "").trim();
    view.dispatch(markPulse(state.tr.replaceWith(from, to, noteLinkNode(title, text))));
    setLinking(null);
    view.focus();
  }

  function openLink(v: RichView) {
    const range = markRange(v.state, schema.marks.link);
    typeLink(range?.href ?? "");
    setLinking(range?.href ?? "");
    place(v);
    queueMicrotask(() => { linkInput?.focus(); linkInput?.select(); });
  }

  function openAsk(v: RichView) {
    const { from, to } = v.state.selection;
    const words = v.state.doc.textBetween(from, to, "\n", "￼").trim();
    if (!words) return;
    setAsking(words);
    queueMicrotask(() => askInput?.focus());
  }

  function sendAsk(question: string) {
    const words = asking();
    const ask = props.suggest?.ask;
    setAsking(null);
    setMenu(null);
    view?.focus();
    if (words && question.trim() && ask) ask(question.trim(), words);
  }

  function applyLink(href: string) {
    if (!view) return;
    const { state } = view;
    if (state.selection.empty && !markRange(state, schema.marks.link)) {
      // No text selected: the address becomes the link text.
      if (href.trim()) view.dispatch(state.tr.replaceSelectionWith(schema.text(href.trim(), [schema.marks.link.create({ href: href.trim() })]), false));
    } else {
      setLink(href)(state, view.dispatch);
    }
    setLinking(null);
    view.focus();
  }

  // How an upload edits this editor's note.
  const removed = () => view == null || view.isDestroyed;
  const noteEdit: NoteEdit = {
    insert(markdown) {
      if (removed()) return;
      const tr = view!.state.tr.replaceSelectionWith(schema.nodes.wikilink.create({ raw: markdown }), false);
      view!.dispatch(tr.insertText(" ").scrollIntoView());
    },
    replace(markdown, next) {
      if (removed()) return;
      let at: number | null = null;
      view!.state.doc.descendants((node, pos) => {
        if (at == null && node.type === schema.nodes.wikilink && node.attrs.raw === markdown) at = pos;
        return at == null;
      });
      if (at == null) return;
      const tr = next ? view!.state.tr.replaceWith(at, at + 1, schema.nodes.wikilink.create({ raw: next })) : view!.state.tr.delete(at, at + 1);
      view!.dispatch(tr);
    }
  };

  // A file dropped at the end of a line goes on a line of its own.
  const dropEdit: NoteEdit = {
    insert(markdown) {
      if (removed()) return;
      const { state } = view!;
      const { $from, empty } = state.selection;
      const block = $from.parent;
      let tr = state.tr;
      // A table cell can't be split, so the file goes in at the caret.
      if (!empty || !block.isTextblock || $from.parentOffset !== block.content.size || (block.content.size > 0 && !splitBlock(state, (t) => { tr = t; }))) {
        noteEdit.insert(markdown);
        return;
      }
      view!.dispatch(tr.replaceSelectionWith(schema.nodes.wikilink.create({ raw: markdown }), false).scrollIntoView());
    },
    replace: (markdown, next) => noteEdit.replace(markdown, next)
  };

  // The link for each added file goes where it was dropped or pasted.
  function addFiles(files: File[], at: number | null) {
    const source = props.attachments;
    if (!view || !source) return;
    if (at != null) view.dispatch(view.state.tr.setSelection(TextSelection.near(view.state.doc.resolve(at))));
    for (const file of files) source.add(file, at != null ? dropEdit : noteEdit);
    view.focus();
  }

  // The insert menu, opened by Tab after a slash (editor/slash.ts) and
  // filtered by what follows it, which a pick replaces, or by "+ Insert"
  // at the caret with no slash (`from` null).
  const [inserting, setInserting] = createSignal<{ from: number | null; query: string; at: { top: number; left: number } | null; index: number } | null>(null);
  const insertItems = (): InsertItem[] => {
    // Blocks can't go in a table cell, so they leave the list there.
    const blocks = !view || insertBlock("table")(view.state);
    const all: InsertItem[] = [
      ...(blocks ? [{ label: "Table", run: (v: RichView) => insertBlock("table")(v.state, v.dispatch) }] : []),
      ...(props.attachments ? coarse()
        ? [{ label: "Photo", run: () => pickImage(false) }, { label: "Camera", run: () => pickImage(true) }]
        : [{ label: "Image", run: () => pickImage(false) }] : []),
      ...(blocks ? [
        { label: "Divider", run: (v: RichView) => insertBlock("divider")(v.state, v.dispatch) },
        { label: "Code block", run: (v: RichView) => insertBlock("code")(v.state, v.dispatch) }
      ] : []),
      // These formats toggle, so they leave the list where the caret already has them.
      ...(["callout", "task"] as const).filter((f) => !view || !active(view.state, f)).map((f) => ({ label: f === "callout" ? "Callout" : "Task list", run: (v: RichView) => runFormat(v, f) })),
      ...(props.references ? linkTriggers(props.references) : [])
    ];
    const q = inserting()?.query.trim().toLowerCase() ?? "";
    return q ? all.filter((item) => item.label.toLowerCase().split(" ").some((w) => w.startsWith(q)) || item.label.toLowerCase().startsWith(q)) : all;
  };
  function pickImage(camera: boolean) {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = "image/*";
    input.multiple = !camera;
    if (camera) input.setAttribute("capture", "environment");
    input.addEventListener("change", () => {
      const files = [...(input.files ?? [])];
      if (files.length) addFiles(files, null);
    });
    input.click();
  }
  function openInsert(v: RichView, from: number | null) {
    let at: { top: number; left: number } | null = null;
    if (!coarse()) {
      try {
        const c = v.coordsAtPos(v.state.selection.head);
        at = { top: c.bottom + 4, left: Math.max(8, Math.min(window.innerWidth - 288, c.left)) };
      } catch { /* no layout: the menu docks */ }
    }
    setInserting({ from, query: "", at, index: 0 });
  }
  // From the toolbar: a selection collapses to its end first.
  function insertFromToolbar() {
    if (!view) return;
    if (!view.state.selection.empty) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)));
    setMenu(null);
    view.focus();
    openInsert(view, null);
  }
  function runInsert(i: number) {
    const item = insertItems()[i];
    const open = inserting();
    setInserting(null);
    if (!view || !item || !open) return;
    if (open.from != null) view.dispatch(view.state.tr.delete(open.from, view.state.selection.from));
    item.run(view);
    view.focus();
  }
  // Keeps an open menu's filter on what follows its slash, and closes it
  // when the caret leaves the slash or the slash is deleted.
  function followSlash(v: RichView) {
    const open = inserting();
    if (!open || open.from == null) return;
    const slash = slashAt(v.state);
    if (slash?.from === open.from) { if (slash.query !== open.query) setInserting({ ...open, query: slash.query, index: 0 }); }
    else setInserting(null);
  }
  function insertKey(e: KeyboardEvent) {
    const open = inserting();
    if (!open) return false;
    const n = insertItems().length;
    const step = stepIndex(e.key, open.index, n);
    if (e.key === "Escape") setInserting(null);
    else if (step != null) setInserting({ ...open, index: step });
    else if ((e.key === "Enter" || e.key === "Tab") && n) runInsert(open.index);
    else return false;
    e.preventDefault();
    return true;
  }

  // The right-click menu of a table cell.
  const [tableMenu, setTableMenu] = createSignal<{ at: { top: number; left: number }; actions: TableAction[]; index: number } | null>(null);
  function runTableAction(i: number) {
    const action = tableMenu()?.actions[i];
    setTableMenu(null);
    if (view && action) {
      action.run(view.state, view.dispatch);
      view.focus();
    }
  }
  function tableMenuKey(e: KeyboardEvent) {
    const m = tableMenu();
    if (!m) return false;
    const step = stepIndex(e.key, m.index, m.actions.length);
    if (e.key === "Escape") setTableMenu(null);
    else if (step != null) setTableMenu({ ...m, index: step });
    else if (e.key === "Enter") runTableAction(m.index);
    else { setTableMenu(null); return false; }
    e.preventDefault();
    return true;
  }
  const closeTableMenu = (e: PointerEvent) => { if (!(e.target as HTMLElement).closest?.(".table-menu")) setTableMenu(null); };
  createEffect(() => {
    if (!tableMenu()) return;
    window.addEventListener("pointerdown", closeTableMenu, true);
    onCleanup(() => window.removeEventListener("pointerdown", closeTableMenu, true));
  });

  onMount(() => {
    parsed = fromMarkdown(rest);
    view = createView(host, createState(parsed.doc, options), {
      ...options,
      renderRaw: (source) => render(source, { exists: props.exists, attachment: props.attachments?.lookup }),
      onFiles: props.attachments ? addFiles : undefined,
      imageUrl: props.attachments ? (name) => props.attachments!.imageUrl(name) : undefined,
      watchFiles: props.attachments ? (fn) => props.attachments!.watch(fn) : undefined,
      uploadState: props.attachments?.uploadState,
      onChange(doc) {
        rest = toMarkdown(doc, parsed);
        props.onBody(front + rest);
      },
      onSelection: (v) => { setTableMenu(null); followSlash(v); place(v); },
      onLinkKey: openLink,
      onOpen: props.onOpen,
      onKey: (e) => tableMenuKey(e) || insertKey(e) || picker.key(e) || suggestions.key(e),
      onTableMenu: (at, actions) => { if (actions.length) setTableMenu({ at: { top: at.top + 4, left: Math.max(8, Math.min(window.innerWidth - 288, at.left)) }, actions, index: 0 }); },
      referenceLabel: (href, saved) => {
        const ref = parseReference(href);
        return ref && props.references ? props.references.label(ref.extensionId, ref.recordId, saved) : Promise.resolve({ text: saved, icon: null });
      },
      referenceSaved: (href, saved) => {
        const ref = parseReference(href);
        return ref && props.references ? props.references.saved(ref.extensionId, ref.recordId, saved) : { text: saved, icon: null };
      }
    });
    view.dom.addEventListener("blur", (e) => {
      picker.close();
      setInserting(null);
      if (!suggestions.holdsFocus(e.relatedTarget)) suggestions.close();
      if (menuEl?.contains(e.relatedTarget as globalThis.Node)) return;
      setMenu(null);
      setLinking(null);
      setAsking(null);
    });
    const reposition = (e: Event) => { suggestions.scrolled(e.target); if (view && menu()) place(view); };
    document.addEventListener("scroll", reposition, true);
    const within = (n: EventTarget | null) => n instanceof globalThis.Node && (view!.dom.contains(n) || !!menuEl?.contains(n));
    const focusIn = (e: FocusEvent) => setFocused(within(e.target));
    const focusOut = (e: FocusEvent) => { if (within(e.target) && !within(e.relatedTarget)) setFocused(false); };
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    // The keyboard opens after the editor takes focus and lifts the toolbar.
    const keyboard = () => { if (view && docked()) requestAnimationFrame(() => clearCaret(view!)); };
    window.visualViewport?.addEventListener("resize", keyboard);
    // Holding Ctrl (⌘ on a Mac) on its own shows each button's shortcut;
    // any other key means a shortcut is being typed, so the hint stays away.
    let hold: ReturnType<typeof setTimeout> | undefined;
    const modifier = isMac ? "Meta" : "Control";
    const down = (e: KeyboardEvent) => {
      clearTimeout(hold);
      if (e.key === modifier && !e.repeat) hold = setTimeout(() => setShowKeys(true), 400);
      else setShowKeys(false);
    };
    const up = () => { clearTimeout(hold); setShowKeys(false); };
    document.addEventListener("keydown", down, true);
    document.addEventListener("keyup", up, true);
    window.addEventListener("blur", up);
    onCleanup(() => {
      clearTimeout(hold);
      document.removeEventListener("scroll", reposition, true);
      document.removeEventListener("focusin", focusIn);
      document.removeEventListener("focusout", focusOut);
      window.visualViewport?.removeEventListener("resize", keyboard);
      document.removeEventListener("keydown", down, true);
      document.removeEventListener("keyup", up, true);
      window.removeEventListener("blur", up);
    });
    const stopEditing = props.attachments?.editing(noteEdit);
    if (stopEditing) onCleanup(stopEditing);
    props.ref?.(() => view?.focus());
  });

  // A body changed outside the editor (the property fields, a sync) is
  // loaded again only when the text after the frontmatter differs.
  createEffect(on(() => props.body, (body) => {
    const [f, r] = splitFrontmatter(body);
    front = f;
    if (r === rest || !view) return;
    rest = r;
    parsed = fromMarkdown(r);
    view.updateState(replaceState(view.state, parsed.doc, options));
  }, { defer: true }));

  onCleanup(() => view?.destroy());

  const formatButton = (b: (typeof BUTTONS)[number][number], keys: boolean) => {
    const shortcut = keys ? keyLabel(b.key ?? KEY_LABEL[b.format]) : undefined;
    return (
      <button
        type="button"
        aria-label={b.label}
        title={shortcut ? `${b.label} (${shortcut})` : b.label}
        aria-pressed={(tick(), view ? active(view.state, b.format) : false)}
        onClick={() => { if (!view) return; if (b.format === "link") openLink(view); else runFormat(view, b.format); }}
      >
        <b.icon size={15} />
        <Show when={shortcut}><kbd aria-hidden="true">{shortcut!.replace(/^(Ctrl|⌘)\+/, "")}</kbd></Show>
      </button>
    );
  };

  // `at` is where the bubble sits over the selection; null when docked.
  const toolbar = (at: () => { top: number; left: number } | null) => (
          <Portal>
            <div
              class="format-menu"
              classList={{ "show-keys": !!at() && showKeys(), docked: !at() }}
              role="toolbar"
              aria-label="Formatting"
              ref={menuEl}
              style={at() ? { top: `${at()!.top}px`, left: `${at()!.left}px` } : undefined}
              onMouseDown={(e) => { if (!(e.target as HTMLElement).closest("input")) e.preventDefault(); }}
            >
              <Show when={asking() == null} fallback={
                <form class="link-form" onSubmit={(e) => { e.preventDefault(); sendAsk(askInput!.value); }}>
                  <input
                    ref={askInput}
                    type="text"
                    aria-label="Ask AI about this"
                    placeholder="Ask about this…"
                    onKeyDown={(e) => { if (e.key === "Escape") { e.preventDefault(); setAsking(null); view?.focus(); } }}
                    onBlur={(e) => { if (!menuEl?.contains(e.relatedTarget as globalThis.Node)) setAsking(null); }}
                  />
                </form>
              }>
              <Show
                when={linking() == null}
                fallback={
                  <form class="link-form" onSubmit={(e) => { e.preventDefault(); pickLink(linkIndex()); }}>
                    <input
                      ref={linkInput}
                      type="text"
                      value={linking() ?? ""}
                      placeholder="Note or link"
                      aria-label="Note or link"
                      role="combobox"
                      aria-expanded={linkRows() > 0}
                      onInput={(e) => typeLink(e.currentTarget.value)}
                      onKeyDown={(e) => {
                        const n = linkRows();
                        if (e.key === "Escape") { e.preventDefault(); setLinking(null); view?.focus(); }
                        else if (stepIndex(e.key, linkIndex(), n) != null) { e.preventDefault(); setLinkIndex(stepIndex(e.key, linkIndex(), n)!); }
                      }}
                      onBlur={(e) => { if (!menuEl?.contains(e.relatedTarget as globalThis.Node)) setLinking(null); }}
                    />
                    <Show when={linking()}>
                      <button type="button" onClick={() => applyLink("")}>Remove</button>
                    </Show>
                  </form>
                }
              >
                <For each={at() ? BUTTONS : DOCKED}>{(group, i) => (
                  <>
                    <Show when={i() > 0}><span class="sep" /></Show>
                    <For each={group}>{(b) => formatButton(b, !!at())}</For>
                  </>
                )}</For>
                <Show when={!at()}>
                  <button type="button" aria-label="Link to a note" title="Link to a note" onClick={() => { if (view) startWikilink(view); }}>[[</button>
                </Show>
                <span class="sep" />
                <button type="button" class="insert" aria-label="Insert" title="Insert (type / then Tab)" onClick={insertFromToolbar}><Plus size={15} /> Insert</button>
                <Show when={props.suggest?.ask}>
                  <span class="sep" />
                  <IconButton label="Ask about this" aria-disabled={(tick(), !view || view.state.selection.empty)} onClick={() => { if (view) openAsk(view); }}>
                    <MessageCircle size={15} />
                  </IconButton>
                </Show>
              </Show>
              </Show>
            </div>
            <Show when={linking() != null && linkRows() > 0}>
              <CaretMenu
                label="Link to"
                items={[...linkNotes().map((n) => noteTitle(n)), ...(linkAddress() ? [`Link to ${linkAddress()}`] : [])]}
                index={linkIndex()}
                onHover={setLinkIndex}
                onPick={pickLink}
                at={at() ? { top: at()!.top + 40, left: at()!.left } : null}
                row={(text) => <span class="ref-title">{text}</span>}
              />
            </Show>
          </Portal>
  );

  return (
    <>
      <div class="rich-host" classList={{ docked: docked() }} ref={host} />
      {picker.view}
      <Show when={inserting()}>{(open) => (
        <Portal>
          <CaretMenu
            label="Insert"
            items={insertItems()}
            index={open().index}
            onHover={(i) => setInserting({ ...open(), index: i })}
            onPick={runInsert}
            at={open().at}
            group={(item, i) => (item.trigger && !insertItems()[i - 1]?.trigger ? "Link to" : undefined)}
            row={(item) => (
              <>
                <span class="ref-title">{item.label}</span>
                <Show when={item.trigger}><kbd class="ref-sub">{item.trigger}</kbd></Show>
              </>
            )}
            empty={<div class="ref-empty">Nothing to insert by that name</div>}
          />
        </Portal>
      )}</Show>
      <Show when={tableMenu()}>{(m) => (
        <Portal>
          <div class="table-menu">
            <CaretMenu label="Table" items={m().actions} index={m().index} onHover={(i) => setTableMenu({ ...m(), index: i })} onPick={runTableAction} at={m().at} row={(a) => <span class="ref-title">{a.label}</span>} />
          </div>
        </Portal>
      )}</Show>
      {suggestions.view}
      <Show when={coarse()} fallback={<Show when={menu()}>{(at) => toolbar(at)}</Show>}>
        <Show when={focused()}>{toolbar(() => null)}</Show>
      </Show>
    </>
  );
}

// Source mode: the whole body, frontmatter included, as Markdown text.
export function SourceEditor(props: { body: string; onBody: (body: string) => void; references?: ReferenceSource | null; suggest?: SuggestSource | null; attachments?: AttachmentSource | null; suggestRef?: (openAtCaret: () => void) => void; ref?: (focus: () => void) => void }) {
  let host!: HTMLDivElement;
  let view: SourceView | undefined;
  const suggestions = noteSuggestions(() => props.suggest ?? null, {
    link(from, to, link) {
      view?.dispatch({ changes: { from, to, insert: link.markdown }, scrollIntoView: true, userEvent: "input.complete" });
    },
    unlink(markdown, text) {
      const at = view?.state.doc.toString().indexOf(markdown) ?? -1;
      if (at >= 0) view!.dispatch({ changes: { from: at, to: at + markdown.length, insert: text } });
    },
    relink(markdown, link) {
      const at = view?.state.doc.toString().indexOf(markdown) ?? -1;
      if (at >= 0) view!.dispatch({ changes: { from: at, to: at + markdown.length, insert: link.markdown }, annotations: Transaction.addToHistory.of(false) });
    },
    text: (from, to) => view?.state.sliceDoc(from, to) ?? "",
    caret: () => view?.state.selection.main.head ?? null,
    anchor: (pos) => {
      const c = view!.coordsAtPos(pos);
      return c ? new DOMRect(c.left, c.top, 0, c.bottom - c.top) : view!.dom.getBoundingClientRect();
    },
    focus: () => view?.focus(),
    refresh: () => { if (view) refreshSourceSuggestions(view); },
    composing: () => view?.composing ?? false,
    focused: () => view?.hasFocus ?? false,
    host: () => host?.closest<HTMLElement>(".doc") ?? null,
    find: (text) => {
      const needle = firstLine(text);
      const at = needle && view ? view.state.doc.toString().indexOf(needle) : -1;
      return at >= 0 ? at : null;
    },
    end: () => view?.state.doc.length ?? 0
  });
  props.suggestRef?.(suggestions.openAtCaret);
  const picker = referencePicker(() => props.references ?? null, (from, to, claim, match) => {
    if (!view) return;
    const insert = claim === WIKILINK_CLAIM ? noteLinkMarkdown(match.title) : `${referenceMarkdown(claim.prefix, match.saved ?? match.title, claim.extensionId, match.id)} `;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: "input.complete" });
    view.focus();
  });
  function typed(v: SourceView) {
    const head = v.state.selection.main;
    if (!head.empty || !v.hasFocus) return null;
    const line = v.state.doc.lineAt(head.head);
    return {
      before: line.text.slice(0, head.head - line.from),
      from: (length: number) => head.head - length,
      to: head.head,
      coords: (pos: number) => v.coordsAtPos(pos)
    };
  }
  const noteEdit: NoteEdit = {
    insert(markdown) {
      if (!view) return;
      const { from, to } = view.state.selection.main;
      view.dispatch({ changes: { from, to, insert: `${markdown} ` }, selection: { anchor: from + markdown.length + 1 }, scrollIntoView: true });
    },
    replace(markdown, next) {
      const at = view?.state.doc.toString().indexOf(markdown) ?? -1;
      if (at >= 0) view!.dispatch({ changes: { from: at, to: at + markdown.length, insert: next } });
    }
  };
  // A file dropped at the end of a line goes on a line of its own.
  const dropEdit: NoteEdit = {
    insert(markdown) {
      if (!view) return;
      const { from, empty } = view.state.selection.main;
      const line = view.state.doc.lineAt(from);
      if (!empty || from !== line.to) {
        noteEdit.insert(markdown);
        return;
      }
      const insert = line.text.trim() ? `\n\n${markdown}` : markdown;
      view.dispatch({ changes: { from, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true });
    },
    replace: (markdown, next) => noteEdit.replace(markdown, next)
  };
  function addFiles(files: File[], at: number | null) {
    const source = props.attachments;
    if (!view || !source) return;
    if (at != null) view.dispatch({ selection: { anchor: at } });
    for (const file of files) source.add(file, at != null ? dropEdit : noteEdit);
    view.focus();
  }

  onMount(() => {
    view = createSource(host, props.body, {
      placeholder: "Write in Markdown. [[Link]] notes, #tag lines, > [!note] callouts.",
      onChange: (doc) => { if (doc !== props.body) props.onBody(doc); },
      onFiles: props.attachments ? addFiles : undefined,
      onKey: (e) => picker.key(e) || suggestions.key(e),
      onCursor: (v) => picker.update(typed(v)),
      extensions: [sourceSuggestions(suggestions.hooks)]
    });
    view.contentDOM.addEventListener("blur", (e) => { if (!suggestions.holdsFocus(e.relatedTarget)) suggestions.close(); });
    const scrolled = (e: Event) => suggestions.scrolled(e.target);
    document.addEventListener("scroll", scrolled, true);
    onCleanup(() => document.removeEventListener("scroll", scrolled, true));
    const stopEditing = props.attachments?.editing(noteEdit);
    if (stopEditing) onCleanup(stopEditing);
    props.ref?.(() => view?.focus());
  });
  createEffect(on(() => props.body, (body) => { if (view) syncSource(view, body); }, { defer: true }));
  onCleanup(() => { view?.destroy(); view = undefined; });
  return <><div class="source-host" ref={host} />{picker.view}{suggestions.view}</>;
}
