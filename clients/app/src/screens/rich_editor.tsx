import { createEffect, createMemo, createSignal, createUniqueId, on, onCleanup, onMount, For, Show, type JSX } from "solid-js";
import { Portal } from "solid-js/web";
import { Bold, ChevronDown, Code, Ellipsis, Heading1, Heading2, Heading3, Info, Italic, Keyboard, Link, List, ListIndentDecrease, ListIndentIncrease, ListOrdered, ListTodo, MessageSquare, Plus, Quote, Redo2, Strikethrough, TextAlignCenter, TextAlignEnd, TextAlignStart, Undo2 } from "lucide-solid";
import type { EditorState } from "prosemirror-state";
import type { EditorView as RichView } from "prosemirror-view";
import { schema, fromMarkdown, noteLinkNode, toMarkdown, type Parsed } from "../editor/markdown_doc";
import { active, createState, createView, insertBlock, markRange, reopenState, replaceState, runFormat, setLink, STEPS, type DrawList, type Format, type TableAction } from "../editor/rich";
import { addEmptyLine, onEmptyLine } from "../editor/tables";
import { dispatchStill, takeMarkdown, touchesSelection, type Taken } from "../editor/take_rich";
import { plain } from "../editor/marks";
import { markPulse } from "../editor/pulse";
import { watchPastes, type PasteHost } from "../editor/paste";
import { pasteOffersPlugin } from "../editor/paste_rich";
import type { Finder } from "../editor/find";
import { richFinder } from "../editor/find_rich";
import { slashAt, slashHint, textBeforeCaret, triggerHint } from "../editor/slash";
import { triggerInsert } from "../editor/triggers";
import { codeHighlight } from "../editor/code_highlight_rich";
import { composeList, listComposer, type DrawComposer } from "../editor/list_composer";
import { refreshRichSuggestions, richSuggestions, richSuggestKey } from "../editor/suggest_rich";
import { noteSuggestions, type SuggestSource } from "./note_suggestions";
import { afterFrontmatter, splitFrontmatter } from "../markdown";
import { render } from "../markdown_render";
import type { NoteEdit } from "../attachments";
import type { Store } from "../store";
import type { Mark, Node } from "prosemirror-model";
import { firstLine, type AttachmentSource, type KeptEditors, type Open, type TakesText } from "./page_editor_common";
import { NodeSelection, Plugin, Selection, TextSelection } from "prosemirror-state";
import { splitBlock } from "prosemirror-commands";
import { closeHistory } from "prosemirror-history";
import { parseAnyRef, referenceHref, referenceLabel, referenceMarkdown } from "../references";
import { MENTION, PROJECT, referencePicker, WIKILINK_CLAIM, type ReferenceSource } from "./reference_picker";
import { CaretMenu, stepIndex } from "./caret_menu";
import { noteLinkMarkdown } from "../note_links";
import { NothingMatches } from "~/ui/empty-state";
import { IconButton } from "~/ui/icon-button";
import { COARSE, NARROW, useMedia } from "~/ui/responsive";
import { rectAnchor } from "~/ui/anchored";
import type { ReferenceElement } from "@floating-ui/dom";
import { noteTitle } from "~/format";
import { Check, Copy, ExternalLink, FileText, RotateCcw } from "lucide-solid";
import { useStore } from "../solid";
import { refreshTaskIcons } from "~/ui/record_card";
import { candidate, offerMenu } from "../menu_target";
import type { Action } from "../actions/action";
import { imageActions } from "../editor/image_view";
import { signalPer } from "../signal_per";
import { isMac, keyLabel, keysOf } from "../shortcuts";
import { scrollParent } from "../lib/glide";
import "../styles/later/note_editor.css";
import "prosemirror-view/style/prosemirror.css";
import "../styles/docked_toolbar.css";
import "../styles/draft-card.css";

// A scheme, "www." or a dotted host: what the Link form treats as an address.
const looksLikeAddress = (text: string) => /^([a-z][\w+.-]*:|www\.)|^[^\s/]+\.[a-z]{2,}(\/|$)/i.test(text);

const BUTTONS: { format: Format; label: string; icon: typeof Bold }[][] = [
  [
    { format: "bold", label: "Bold", icon: Bold },
    { format: "italic", label: "Italic", icon: Italic },
    { format: "strike", label: "Strikethrough", icon: Strikethrough },
    { format: "code", label: "Code", icon: Code },
    { format: "link", label: "Link", icon: Link }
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
  ],
  [
    { format: "left", label: "Align left", icon: TextAlignStart },
    { format: "center", label: "Align centre", icon: TextAlignCenter },
    { format: "right", label: "Align right", icon: TextAlignEnd }
  ]
];
const BY_FORMAT = new Map(BUTTONS.flat().map((b) => [b.format, b]));

// A button of the toolbar docked above the on-screen keyboard. `enabled`
// and `pressed` are asked of the editor's state; `glyph` stands in for an icon.
interface Tool { label: string; icon?: typeof Bold; glyph?: string; run: (v: RichView, button: HTMLElement) => void; enabled?: (s: EditorState) => boolean; pressed?: (s: EditorState) => boolean }

// A row of the insert menu; `trigger` is what a "Link to" row types, shown
// at the row's end. One that `asks` has a field of its own, which takes the
// focus, and leaves the undo list alone until it is answered.
interface InsertItem { label: string; trigger?: string; run: (v: RichView) => void; asks?: boolean }

const CORE = WIKILINK_CLAIM.extensionId;
const CORE_LABELS: Record<string, string> = { task: "Task", event: "Event" };

// "Link to" rows: a note `[[`, a mention `@`, a project `+`, then each
// other claim's prefix or keyword, which opens the record picker as if
// typed. `open` opens it on a trigger character, which typed alone waits for Tab.
function linkTriggers(source: ReferenceSource, open: (v: RichView) => void): InsertItem[] {
  const rows: [string, string][] = [...(source.notes ? [["Note", WIKILINK_CLAIM.prefix] as [string, string]] : []), ["Mention", MENTION], ["Project", PROJECT]];
  for (const claim of source.claims()) {
    const trigger = claim.prefix || (claim.keyword ? `${claim.keyword}:` : "");
    if (!trigger || rows.some(([, t]) => t === trigger) || (claim.extensionId === CORE && !CORE_LABELS[claim.keyword ?? ""])) continue;
    rows.push([claim.extensionId === CORE ? CORE_LABELS[claim.keyword!]! : claim.extensionName, trigger]);
  }
  return rows.map(([label, trigger]) => ({
    label,
    trigger,
    run: (v) => {
      v.focus();
      const text = trigger === WIKILINK_CLAIM.prefix ? trigger : triggerInsert(textBeforeCaret(v.state), trigger);
      v.dispatch(v.state.tr.insertText(text).scrollIntoView());
      if (trigger.length === 1) open(v);
    }
  }));
}

// Text from outside goes in once typing pauses for this long, or after this wait.
const PAUSE_MS = 300;
const PAUSE_WAIT_MS = 2000;
const REFUSED_MS = 5000;

// Edit mode: the page formatted as it reads, edited in place. The
// frontmatter is not part of the editor; the property fields above edit it.
export function RichEditor(props: { store?: Store | undefined; body: string; onBody: (body: string) => void; exists: (title: string) => boolean; onOpen: Open; references?: ReferenceSource | null; suggest?: SuggestSource | null; paste?: PasteHost | null; attachments?: AttachmentSource | null; suggestRef?: (openAtCaret: () => void) => void; ref?: (focus: (start?: boolean) => void) => void; scroller?: () => HTMLElement | null | undefined; onDraftDiscard?: (hash: string) => void; liveList?: DrawList; listComposer?: DrawComposer; findRef?: ((finder: Finder | null) => void) | undefined; onTop?: () => void; kept?: KeptEditors; takeRef?: ((takes: TakesText | null) => void) | undefined }) {
  let host!: HTMLDivElement;
  let view: RichView | undefined;
  let parsed: Parsed;
  let [front, rest] = splitFrontmatter(props.body);
  // `room` is the most width the toolbar may take.
  const [menu, setMenu] = createSignal<{ top: number; left: number; room: number } | null>(null);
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
  // On a phone the docked toolbar keeps the steps a phone keyboard lacks and
  // puts the rest under More, which opens above it and keeps the keyboard up.
  const phone = useMedia(NARROW);
  const [more, setMore] = signalPer(docked, false);
  const moreId = createUniqueId();

  const suggestions = noteSuggestions(() => props.suggest ?? null, {
    link(from, to, link) {
      if (!view) return null;
      const { tr } = view.state;
      // Only words inside one line change: its block and the marks on the
      // words (bold, italic) stay.
      const $from = tr.doc.resolve(from);
      const $to = tr.doc.resolve(to);
      if (!$from.sameParent($to) || !$from.parent.isTextblock) return null;
      const marks = (from < to ? $from.marksAcross($to) : $from.marks())?.filter((m) => m.type !== schema.marks.link) ?? [];
      const node = link.kind === "wikilink" ? schema.nodes.wikilink.create({ raw: link.markdown }, null, marks)
        : link.kind === "notelink" ? schema.text(link.text, [...marks, schema.marks.link.create({ href: link.href })])
        : link.kind === "reference" ? schema.nodes.reference.create({ raw: link.markdown, href: link.href, label: link.label }, null, marks)
        : link.markdown ? schema.text(link.markdown, marks) : null;
      if (node && !$from.parent.canReplaceWith($from.index(), $to.indexAfter(), node.type, node.marks)) return null;
      const was = { content: tr.doc.slice(from, to).content, marks };
      if (node) tr.replaceWith(from, to, node);
      else tr.delete(from, to);
      // Framed now, not after the typing pause: a frame then would read the
      // link as the person writing in the line and drop its Undo.
      view.dispatch(markPulse(tr).setMeta(richSuggestKey, true).scrollIntoView());
      return { was };
    },
    unlink(markdown, text, near, was) {
      if (!view) return;
      const found: { at: number; size: number; marks: readonly Mark[] }[] = [];
      // A Markdown link is held as its words with a link mark.
      const href = /\]\(([^)]*)\)$/.exec(markdown)?.[1];
      view.state.doc.descendants((node, pos) => {
        if ((node.type === schema.nodes.wikilink || node.type === schema.nodes.reference) && node.attrs.raw === markdown) found.push({ at: pos, size: node.nodeSize, marks: node.marks });
        else if (href && node.isText && node.marks.some((m) => m.type === schema.marks.link && m.attrs.href === href)) found.push({ at: pos, size: node.nodeSize, marks: node.marks.filter((m) => m.type !== schema.marks.link) });
        else if (node.isText && node.text!.includes(markdown)) found.push({ at: pos + node.text!.indexOf(markdown), size: markdown.length, marks: node.marks });
        return true;
      });
      const hit = found.find((f) => f.at >= near) ?? found[0];
      if (!hit) return;
      // Read at once, so a short one isn't taken for typing.
      const tr = view.state.tr.setMeta(richSuggestKey, true);
      const end = hit.at + hit.size;
      if (!was) { view.dispatch(markPulse(tr.insertText(text, hit.at, end))); return; }
      // A link beside other words, and not over them, came with a space.
      const space = !was.content.size && tr.doc.textBetween(end, Math.min(end + 1, tr.doc.content.size)) === " " ? 1 : 0;
      tr.replaceWith(hit.at, end + space, was.content);
      // A mark put on the link since, or taken off it, goes for its words too.
      const back = hit.at + was.content.size;
      for (const m of hit.marks) if (!m.isInSet(was.marks)) tr.addMark(hit.at, back, m);
      for (const m of was.marks) if (!m.isInSet(hit.marks)) tr.removeMark(hit.at, back, m);
      view.dispatch(markPulse(tr));
    },
    relink(markdown, link) {
      if (!view) return;
      const tr = view.state.tr;
      view.state.doc.descendants((node, pos) => {
        if (node.type === schema.nodes.reference && node.attrs.raw === markdown) tr.setNodeMarkup(pos, undefined, { ...node.attrs, raw: link.markdown, href: link.href });
      });
      if (tr.docChanged) view.dispatch(tr.setMeta("addToHistory", false));
    },
    text: (from, to) => {
      // A block boundary reads as a line break, so words checked against
      // this never match a range that crosses one.
      try { return view!.state.doc.textBetween(from, to, "\n", "￼"); } catch { return ""; }
    },
    caret: () => view?.state.selection.head ?? null,
    anchor: (pos) => {
      try {
        const c = view!.coordsAtPos(pos);
        return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
      } catch {
        return null;
      }
    },
    block: (pos) => {
      try {
        const at = view!.state.doc.resolve(pos);
        const el = view!.nodeDOM(at.before(at.depth));
        return el instanceof HTMLElement ? el : null;
      } catch {
        return null;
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
  const paste = watchPastes(() => props.paste ?? null, () => props.suggest ?? null, {
    caret: () => {
      try {
        const c = view!.coordsAtPos(view!.state.selection.head);
        return new DOMRect(c.left, c.top, 0, c.bottom - c.top);
      } catch {
        return null;
      }
    },
    dom: () => view?.dom ?? null,
    body: () => front + rest,
    // One step on the undo list that leaves the caret where it was.
    setBody: (body) => {
      const [f, r] = splitFrontmatter(body);
      if (!view || f !== front) { props.onBody(body); return; }
      const next = fromMarkdown(r).doc;
      const start = view.state.doc.content.findDiffStart(next.content);
      if (start == null) return;
      let { a, b } = view.state.doc.content.findDiffEnd(next.content)!;
      const overlap = start - Math.min(a, b);
      if (overlap > 0) { a += overlap; b += overlap; }
      view.dispatch(closeHistory(view.state.tr.replace(start, a, next.slice(start, b))));
    },
    inCode: () => !!view?.state.selection.$from.parent.type.spec.code,
    focus: () => view?.focus()
  });
  // The name shown for a link to a record until its own is read.
  const savedPill = (href: string, saved: string) => {
    const ref = parseAnyRef(href);
    return ref && props.references ? props.references.saved(ref.extensionId, ref.recordId, saved) : { text: saved, icon: null };
  };
  if (props.store) createEffect(on(useStore(props.store), () => { if (view) refreshTaskIcons(view.dom, savedPill); }, { defer: true }));
  // Auto makes no records from lines that a replacement changed.
  const find = richFinder((node) => savedPill(node.attrs.href, node.attrs.label).text, (change) => suggestions.outside(change));
  const options = {
    placeholder: "Start writing",
    exists: (title: string) => props.exists(title),
    insert: { shown: () => !coarse(), open: insertAtLine },
    plugins: [
      find.plugin,
      pasteOffersPlugin(paste),
      richSuggestions(suggestions.hooks),
      slashHint({ shown: () => !coarse(), matches: (query) => insertRows(query).length > 0, onOpen: (from) => { if (view) openInsert(view, from); } }),
      triggerHint({ chars: () => picker.chars(), shown: () => !coarse(), onOpen: () => { if (view) picker.openHere(typed(view)); } }),
      // "@" over a selection asks an agent about it (G38) and keeps the text.
      new Plugin({ props: { handleTextInput: (v, from, to, text) => text === MENTION && from !== to
        && picker.askOn({ text: v.state.doc.textBetween(from, to, "\n", "\uFFFC"), coords: () => v.coordsAtPos(from), context: v.dom }) } }),
      codeHighlight(),
      ...(props.listComposer ? [listComposer(props.listComposer)] : [])
    ]
  };

  const picker = referencePicker(() => props.references ?? null, (from, to, claim, match, expect) => {
    if (!view) return;
    if (expect != null && (from < 0 || to > view.state.doc.content.size || view.state.doc.textBetween(from, to, "\n", "\uFFFC") !== expect)) return;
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

  // The change that text from outside would make, kept for when it goes in.
  let tried: { doc: EditorState["doc"]; rest: string; taken: Taken | null } | null = null;
  const taking = (next: string) => {
    const { doc } = view!.state;
    if (tried?.doc !== doc || tried.rest !== next) tried = { doc, rest: next, taken: takeMarkdown(view!.state, next) };
    return tried.taken;
  };
  // Set while text from outside goes in, which the member didn't type.
  let outside = false;
  let pressed = false;
  // When the member last typed, and when something first waited for a pause.
  let typedAt = 0;
  let waitedAt = 0;
  // Since when text waits that can't go in as a change of some blocks.
  let refusedAt = 0;
  const takes: TakesText = {
    ready(body) {
      if (!view) return true;
      if (view.composing || view.dragging || pressed || host.querySelector(".drag-source")) return false;
      const now = performance.now();
      if (now - typedAt < PAUSE_MS) {
        waitedAt ||= now;
        if (now - waitedAt < PAUSE_WAIT_MS) return false;
      }
      waitedAt = 0;
      const next = splitFrontmatter(body)[1];
      if (next === rest || !view.hasFocus() || !view.state.doc.textContent || !next.trim() || taking(next)) { refusedAt = 0; return true; }
      // Then the editor starts again with it, which drops the undo list.
      refusedAt ||= now;
      return now - refusedAt > REFUSED_MS;
    },
    touches(body, line) {
      const next = splitFrontmatter(body)[1];
      if (!view?.hasFocus() || next === rest) return false;
      // Reading the whole note is slow in a long one, so not for a line whose
      // words are not where the caret is.
      const here = new Set(view.state.selection.$from.parent.textContent.split(/[^\p{L}\p{N}]+/u));
      const words = plain(line).split(/[^\p{L}\p{N}]+/u).filter(Boolean);
      if (words.length && words.filter((word) => here.has(word)).length * 3 < words.length) return false;
      const taken = taking(next);
      return !taken || touchesSelection(view.state, taken);
    }
  };

  // The text of the block up to the cursor, outside code and links.
  function typed(v: RichView) {
    const before = textBeforeCaret(v.state);
    if (before == null || !v.hasFocus()) return null;
    const { selection } = v.state;
    return {
      before,
      from: (length: number) => selection.from - length,
      to: selection.from,
      coords: (pos: number) => v.coordsAtPos(pos),
      context: v.dom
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
    // A selected image has no text to format; it has its own menu.
    const embed = sel instanceof NodeSelection && (node?.type === schema.nodes.image || (node?.type === schema.nodes.wikilink && String(node.attrs.raw).startsWith("!")));
    const idle = sel.empty || !v.hasFocus() || node?.type === schema.nodes.raw || node?.type === schema.nodes.drawing || embed;
    if (linking() == null && asking() == null && idle) {
      setMenu(null);
      // One opened on an empty line has no selection to lose.
      const kept = inserting()?.kept;
      if (kept && kept.from !== kept.to) setInserting(null);
      return;
    }
    const start = v.coordsAtPos(sel.from);
    const end = v.coordsAtPos(sel.to);
    // Inside the note's pane and the window; narrower than the toolbar,
    // it wraps onto more rows.
    const leaf = v.dom.closest(".leaf")?.getBoundingClientRect();
    const minLeft = Math.max(0, leaf?.left ?? 0) + 8;
    const maxRight = Math.min(window.innerWidth, leaf?.right ?? window.innerWidth) - 8;
    const room = Math.max(0, maxRight - minLeft);
    // Shown at once with its room set, so it can be measured.
    setMenu((m) => ({ top: m?.top ?? start.top - 44, left: m?.left ?? minLeft, room }));
    const shown = !!menuEl?.isConnected;
    let width = shown ? Math.ceil(menuEl!.getBoundingClientRect().width) : Math.min(360, room);
    // A wrapped toolbar keeps the full room; narrowed to its longest row,
    // it wraps the same.
    const rows = shown ? menuEl!.querySelector(".format-groups") : null;
    if (rows) {
      const groups = [...rows.children] as HTMLElement[];
      const edge = Math.max(...groups.map((c) => c.getBoundingClientRect().right));
      width = Math.ceil(width - (rows.getBoundingClientRect().right - edge));
      // A group that starts a row drops its divider; groups above the last
      // row show their shortcut hints above, clear of the row under them.
      const last = groups.at(-1)!.offsetTop;
      groups.forEach((g, i) => {
        g.toggleAttribute("data-row-start", i === 0 || g.offsetTop > groups[i - 1]!.offsetTop);
        g.toggleAttribute("data-above", g.offsetTop < last);
      });
    }
    const height = shown ? menuEl!.offsetHeight : 36;
    const left = Math.max(minLeft, Math.min(maxRight - width, (start.left + end.left) / 2 - width / 2));
    // Above the selection when it fits under the note's header (its title
    // and toolbar) and the top of what scrolls, else below it.
    const header = v.dom.closest(".doc")?.querySelector(":scope > .toolbar")?.getBoundingClientRect().bottom ?? 0;
    const pane = scrollParent(v.dom)?.getBoundingClientRect().top ?? 0;
    const above = start.top - height - 8;
    const top = above >= Math.max(header, pane, 8) ? above : end.bottom + 8;
    setMenu({ top, left, room: rows ? width : room });
    setTick((n) => n + 1);
    if (!shown) requestAnimationFrame(() => { if (view && menu() && menuEl?.isConnected) place(view); });
  }

  // Scrolls the caret above the docked toolbar, or the find sheet that takes
  // its place, when it would sit under it.
  function clearCaret(v: RichView) {
    const bar = document.querySelector(".find-sheet") ?? menuEl;
    if (!bar || !v.hasFocus()) return;
    let caret: { bottom: number };
    try { caret = v.coordsAtPos(v.state.selection.head); } catch { return; }
    const over = caret.bottom + 8 - bar.getBoundingClientRect().top;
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

  // The app's menu for what a right-click landed on in the note: a
  // record's or a note's own menu for a reference or [[link]], the link
  // and image toolbars' actions, and a checkbox's tick.
  function objectMenu(e: MouseEvent, el: HTMLElement, v: RichView) {
    const own = (entries: Action[]) => { if (entries.length) offerMenu(e, { kind: "own", entries: () => entries, el }); };
    if (el.matches("li.todo > input")) {
      const box = el as HTMLInputElement;
      return own([{ label: box.checked ? "Mark not done" : "Mark done", glyph: box.checked ? RotateCcw : Check, run: () => box.click() }]);
    }
    if (el.matches(".image-frame")) return own(imageActions(el) ?? []);
    const wiki = el.dataset.wiki;
    if (wiki != null) {
      const open = () => props.onOpen({ wiki, ...(el.dataset.embed != null && { file: true }) });
      if (el.dataset.embed != null) return own([{ label: "Open", glyph: FileText, run: open }]);
      return offerMenu(e, { kind: "wiki", name: wiki, missing: () => [{ label: "Open", glyph: FileText, run: open }], el });
    }
    const href = el.getAttribute("href");
    if (el.dataset.ref != null || href?.startsWith("#/")) {
      const target = candidate(el);
      if (target) offerMenu(e, target);
      return;
    }
    if (!href) return;
    const caret = () => {
      const hit = v.posAtCoords({ left: e.clientX, top: e.clientY });
      if (hit) v.dispatch(v.state.tr.setSelection(TextSelection.create(v.state.doc, hit.pos)));
    };
    own([
      { label: "Open link", glyph: ExternalLink, run: () => props.onOpen({ href, text: el.textContent || "" }) },
      { label: "Edit link", glyph: Link, keys: keysOf("link"), run: () => { caret(); openLink(v); } },
      { label: "Copy link address", glyph: Copy, run: () => void navigator.clipboard?.writeText(href) }
    ]);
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

  // The block that "Add to note" put in last.
  let added: Node | null = null;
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
    },
    insertBlock(markdown) {
      if (removed()) return;
      const { doc, selection: { $to } } = view!.state;
      let from = doc.content.size, to = from, line = doc.lastChild;
      if (props.kept?.cursor) {
        // Not in a list, quote or table, but between the blocks of the note
        // or of a column.
        let depth = $to.depth;
        while (depth && $to.node(depth).type !== schema.nodes.column) depth--;
        line = $to.depth > depth ? $to.node(depth + 1) : null;
        from = to = line ? $to.after(depth + 1) : $to.pos;
        // After those added there before.
        for (let next = doc.resolve(to).nodeAfter; next?.type === schema.nodes.drawing; next = doc.resolve(to).nodeAfter) from = to += next.nodeSize;
      }
      // It takes the place of an empty line.
      if (line?.type === schema.nodes.paragraph && !line.content.size && doc.resolve(to).nodeBefore === line) from -= line.nodeSize;
      added = fromMarkdown(markdown).doc.firstChild!;
      view!.dispatch(closeHistory(view!.state.tr.replaceWith(from, to, added)));
      view!.dispatch(closeHistory(view!.state.tr));
      const el = view!.nodeDOM(from);
      if (el instanceof HTMLElement) el.scrollIntoView({ block: "nearest" });
    },
    removeBlock(markdown) {
      if (removed()) return false;
      const [block] = fromMarkdown(markdown).doc.children;
      let at: number | null = null, own = false;
      view!.state.doc.descendants((node, pos) => {
        if (!own && node.eq(block!)) { at = pos; own = node === added; }
        return !node.isTextblock;
      });
      if (at == null) return false;
      view!.dispatch(closeHistory(view!.state.tr.delete(at, at + block!.nodeSize)));
      return true;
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
  // in the toolbar or "+" beside an empty line (`from` null), which stays
  // open over the selection it `kept` until a pick lands after it.
  const [inserting, setInserting] = createSignal<{ from: number | null; query: string; anchor: ReferenceElement | null; index: number; kept?: { from: number; to: number } } | null>(null);
  const insertQuery = createMemo(() => inserting()?.query ?? null);
  // Built again only when the menu opens or its filter changes: new rows
  // under a still pointer would fire mouseenter, and so a hover, again.
  const insertItems = createMemo(() => insertRows(insertQuery() ?? ""));
  function insertRows(query: string): InsertItem[] {
    // Blocks can't go in a table cell, so they leave the list there.
    const blocks = !view || insertBlock("table")(view.state);
    const all: InsertItem[] = [
      ...(blocks ? [{ label: "Table", run: (v: RichView) => insertBlock("table")(v.state, v.dispatch) }] : []),
      ...(props.attachments ? coarse()
        ? [{ label: "Photo", run: () => pickImage(false) }, { label: "Camera", run: () => pickImage(true) }]
        : [{ label: "Image", run: () => pickImage(false) }] : []),
      ...(blocks ? [
        { label: "Divider", run: (v: RichView) => insertBlock("divider")(v.state, v.dispatch) },
        { label: "Code block", run: (v: RichView) => insertBlock("code")(v.state, v.dispatch) },
        ...(props.listComposer ? [{ label: "Live list", asks: true, run: (v: RichView) => composeList(v.state, v.dispatch) }] : [])
      ] : []),
      // These formats toggle, so they leave the list where the caret already has them.
      ...(["callout", "task"] as const).filter((f) => !view || !active(view.state, f)).map((f) => ({ label: f === "callout" ? "Callout" : "Task list", run: (v: RichView) => runFormat(v, f) })),
      ...(props.references ? linkTriggers(props.references, (v) => picker.openHere(typed(v))) : [])
    ];
    const q = query.trim().toLowerCase();
    return q ? all.filter((item) => item.label.toLowerCase().split(" ").some((w) => w.startsWith(q)) || item.label.toLowerCase().startsWith(q)) : all;
  }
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
  function openInsert(v: RichView, from: number) {
    const anchor = coarse() ? null : rectAnchor(() => { try { return v.coordsAtPos(from); } catch { return null; } }, v.dom);
    setInserting({ from, query: slashAt(v.state)?.query ?? "", anchor, index: 0 });
  }
  function insertFromToolbar(button: HTMLElement) {
    if (!view) return;
    const { from, to } = view.state.selection;
    view.focus();
    setInserting({ from: null, query: "", anchor: coarse() ? null : button, index: 0, kept: { from, to } });
  }
  // "+" beside an empty line, pressed: the caret goes to that line, `at`,
  // and the menu opens there. Pressed again, it closes.
  let linePlus: HTMLElement | undefined;
  function insertAtLine(at: number, button: HTMLElement) {
    if (!view) return;
    const v = view;
    const open = inserting()?.kept?.from === at;
    // What is picked is one step on the undo list, apart from the typing before it.
    v.dispatch(closeHistory(v.state.tr.setSelection(TextSelection.create(v.state.doc, at))));
    v.focus();
    linePlus = button;
    setInserting(open ? null : { from: null, query: "", anchor: rectAnchor(() => { try { return v.coordsAtPos(at); } catch { return null; } }, v.dom), index: 0, kept: { from: at, to: at } });
  }
  createEffect(() => {
    const open = String(!!inserting()?.kept);
    linePlus?.setAttribute("aria-expanded", open);
  });
  function runInsert(i: number) {
    const item = insertItems()[i];
    const open = inserting();
    setInserting(null);
    if (!view || !item || !open) return;
    if (open.from != null) view.dispatch(view.state.tr.delete(open.from, view.state.selection.from).setMeta("addToHistory", !item.asks));
    // The pick lands after the selection rather than over it.
    else if (!view.state.selection.empty) view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.to)));
    item.run(view);
    if (!item.asks) view.focus();
  }
  // Keeps an open menu's filter on what follows its slash, and closes it
  // when the caret leaves the slash or the slash is deleted, or, opened
  // from the toolbar, when the selection changes.
  function followSlash(v: RichView) {
    const open = inserting();
    if (!open) return;
    if (open.kept) {
      const { from, to } = v.state.selection;
      if (from !== open.kept.from || to !== open.kept.to) setInserting(null);
      return;
    }
    if (open.from == null) return;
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
  // Escape, once no list is open, closes the toolbar by collapsing the selection.
  function toolbarKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !view || !menu() || view.state.selection.empty) return false;
    view.dispatch(view.state.tr.setSelection(TextSelection.create(view.state.doc, view.state.selection.head)));
    e.preventDefault();
    return true;
  }

  // Up from the first line of the text.
  function topKey(e: KeyboardEvent) {
    if (e.key !== "ArrowUp" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !view || !props.onTop) return false;
    const { doc, selection } = view.state;
    const first = Selection.atStart(doc);
    const top = selection instanceof NodeSelection ? selection.from === first.from
      : selection.empty && selection.$from.start() === first.$from.start() && view.endOfTextblock("up");
    if (!top) return false;
    e.preventDefault();
    props.onTop();
    return true;
  }

  // The right-click menu of a table cell.
  const [tableMenu, setTableMenu] = createSignal<{ anchor: ReferenceElement; actions: TableAction[]; index: number } | null>(null);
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
    const kept = props.kept?.rich;
    const same = !!kept?.undo && kept.rest === rest;
    parsed = same ? kept!.parsed : fromMarkdown(rest);
    const state = same ? reopenState(kept!.state, options) : kept ? replaceState(kept.state, parsed.doc, options) : createState(parsed.doc, options);
    view = createView(host, state, {
      ...options,
      store: props.store,
      renderRaw: (source) => render(source, { exists: props.exists, attachment: props.attachments?.lookup }),
      onFiles: props.attachments ? addFiles : undefined,
      imageUrl: props.attachments ? (name) => props.attachments!.imageUrl(name) : undefined,
      watchFiles: props.attachments ? (fn) => props.attachments!.watch(fn) : undefined,
      uploadState: props.attachments?.uploadState,
      lookupFile: props.attachments?.lookup,
      scroller: props.scroller,
      onDraftDiscard: (hash) => props.onDraftDiscard?.(hash),
      liveList: props.liveList,
      onChange(doc) {
        const next = afterFrontmatter(front, toMarkdown(doc, parsed));
        // More than came from outside: a block wrote what was typed in it as it was drawn again.
        if (outside && next === rest) return;
        typedAt = performance.now();
        rest = next;
        props.onBody(front + rest);
      },
      onSelection: (v) => { setTableMenu(null); setMore(false); followSlash(v); place(v); },
      onLinkKey: openLink,
      onOpen: props.onOpen,
      onKey: (e) => tableMenuKey(e) || insertKey(e) || picker.key(e) || suggestions.key(e) || toolbarKey(e) || moreKey(e) || topKey(e),
      onObjectMenu: objectMenu,
      onTableMenu: (at, actions) => { if (actions.length) setTableMenu({ anchor: rectAnchor(() => ({ left: at.left, top: at.top, bottom: at.top }), view!.dom), actions, index: 0 }); },
      referenceLabel: (href, saved) => {
        const ref = parseAnyRef(href);
        return ref && props.references ? props.references.label(ref.extensionId, ref.recordId, saved) : Promise.resolve({ text: saved, icon: null });
      },
      referenceSaved: savedPill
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
    // The formatting toolbar has nothing to do in a live list.
    const inList = (n: EventTarget | null) => n instanceof Element && !!n.closest(".live-list, .live-composer");
    const within = (n: EventTarget | null) => n instanceof globalThis.Node && !inList(n) && (view!.dom.contains(n) || !!menuEl?.contains(n));
    const focusIn = (e: FocusEvent) => {
      setFocused(within(e.target));
      if (props.kept && e.target === view!.dom) props.kept.cursor = true;
    };
    const focusOut = (e: FocusEvent) => { if (within(e.target) && !within(e.relatedTarget)) setFocused(false); };
    document.addEventListener("focusin", focusIn);
    document.addEventListener("focusout", focusOut);
    // The keyboard opens after the editor takes focus and lifts the toolbar.
    const keyboard = () => { if (view && docked()) requestAnimationFrame(() => clearCaret(view!)); };
    window.visualViewport?.addEventListener("resize", keyboard);
    // Holding Ctrl (⌘ on a Mac) on its own shows each button's shortcut;
    // any other key means a shortcut is being typed, so the hint stays away.
    let hold: ReturnType<typeof setTimeout> | undefined;
    const modifier = isMac() ? "Meta" : "Control";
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
    const press = () => { pressed = true; };
    const letGo = () => { pressed = false; };
    // The handles that drag a block stand beside the text, in the host.
    host.addEventListener("pointerdown", press);
    for (const type of ["pointerup", "pointercancel", "dragend", "drop"]) window.addEventListener(type, letGo, true);
    onCleanup(() => { for (const type of ["pointerup", "pointercancel", "dragend", "drop"]) window.removeEventListener(type, letGo, true); });
    props.takeRef?.(takes);
    onCleanup(() => props.takeRef?.(null));
    const stopEditing = props.attachments?.editing(noteEdit);
    if (stopEditing) onCleanup(stopEditing);
    props.ref?.((start) => {
      if (start && view) view.dispatch(view.state.tr.setSelection(Selection.atStart(view.state.doc)).scrollIntoView());
      view?.focus();
    });
    props.findRef?.(find.finder);
    onCleanup(() => props.findRef?.(null));
  });

  // A body changed outside the editor (the property fields, a sync) is
  // loaded again only when the text after the frontmatter differs.
  createEffect(on(() => props.body, (body) => {
    const [f, r] = splitFrontmatter(body);
    front = f;
    if (r === rest || !view) return;
    rest = r;
    const taken = view.composing ? null : taking(r);
    if (taken) {
      parsed = taken.parsed;
      outside = true;
      try { suggestions.outside(() => dispatchStill(view!, taken, props.scroller?.() ?? scrollParent(view!.dom))); } finally { outside = false; }
      return;
    }
    parsed = fromMarkdown(r);
    const { doc } = parsed;
    suggestions.outside(() => {
      // The caret stays on its line at the end, not in the table above it.
      const under = onEmptyLine(view!.state);
      view!.updateState(replaceState(view!.state, doc, options));
      if (under) view!.dispatch(addEmptyLine(view!.state));
    });
  }, { defer: true }));

  onCleanup(() => {
    if (view && props.kept) props.kept.rich = { state: view.state, parsed, rest, undo: !suggestions.undoRemoves() };
    view?.destroy();
  });

  const formatButton = (b: (typeof BUTTONS)[number][number], keys: boolean) => {
    const shortcut = () => (keys && keysOf(b.format) ? keyLabel(keysOf(b.format)!) : undefined);
    return (
      <button
        type="button"
        aria-label={b.label}
        title={shortcut() ? `${b.label} (${shortcut()})` : b.label}
        aria-pressed={(tick(), view ? active(view.state, b.format) : false)}
        onClick={() => { if (!view) return; if (b.format === "link") openLink(view); else runFormat(view, b.format); }}
      >
        <b.icon size={16} />
        <Show when={shortcut()}>{(label) => <kbd aria-hidden="true">{label().replace(/^(Ctrl\+|⌘)/, "")}</kbd>}</Show>
      </button>
    );
  };

  const format = (f: Format, label?: string): Tool => {
    const b = BY_FORMAT.get(f)!;
    return { label: label ?? b.label, icon: b.icon, run: (v) => { if (f === "link") openLink(v); else runFormat(v, f); }, pressed: (s) => active(s, f) };
  };
  const step = (name: keyof typeof STEPS, label: string, icon: typeof Bold): Tool => ({
    label, icon, enabled: (s) => STEPS[name](s), run: (v) => { STEPS[name](v.state, v.dispatch, v); v.focus(); }
  });
  const undoTool = step("undo", "Undo", Undo2);
  const firstTools: Tool[] = [
    format("task"),
    step("indent", "Indent", ListIndentIncrease),
    step("outdent", "Outdent", ListIndentDecrease),
    { label: "Link to a note", glyph: "[[", run: startWikilink }
  ];
  const moreTools = (): Tool[] => [
    step("redo", "Redo", Redo2),
    format("bold"), format("italic"), format("strike"), format("h2", "Heading"), format("link"), format("bullet"),
    { label: "Insert", icon: Plus, run: (_, button) => insertFromToolbar(button) },
    format("left"), format("center"), format("right"),
    ...(props.suggest?.ask ? [{ label: "Ask about this", icon: MessageSquare, enabled: (s: EditorState) => !s.selection.empty, run: openAsk }] : [])
  ];
  // A tablet has the room for everything in one row.
  const barTools = (): Tool[] => phone() ? [undoTool, ...firstTools] : [undoTool, ...moreTools().slice(0, 1), ...firstTools, ...moreTools().slice(1)];
  const toolButton = (t: Tool, named: boolean): JSX.Element => (
    <button
      type="button"
      aria-label={named ? undefined : t.label}
      title={named ? undefined : t.label}
      aria-pressed={t.pressed ? (tick(), !!view && t.pressed(view.state)) : undefined}
      aria-disabled={t.enabled ? (tick(), !view || !t.enabled(view.state)) : undefined}
      onClick={(e) => {
        if (!view || (t.enabled && !t.enabled(view.state))) return;
        setMore(false);
        t.run(view, e.currentTarget);
      }}
    >
      {t.icon ? <t.icon size={16} aria-hidden="true" /> : t.glyph}
      <Show when={named}><span>{t.label}</span></Show>
    </button>
  );
  function moreKey(e: KeyboardEvent) {
    if (e.key !== "Escape" || !more()) return false;
    setMore(false);
    e.preventDefault();
    return true;
  }
  // The editor keeps its selection, so the next tap or focus puts the caret back.
  const hideKeyboard = () => { setMore(false); view?.dom.blur(); };
  const dockedBar = () => (
    <>
      <div class="format-row">
        <For each={barTools()}>{(t) => toolButton(t, false)}</For>
        <Show when={phone()}>
          <button type="button" aria-label="More formatting" title="More formatting" aria-expanded={more()} aria-controls={moreId} onClick={() => setMore((m) => !m)}>
            <Ellipsis size={16} aria-hidden="true" />
          </button>
        </Show>
      </div>
      <button type="button" class="hide-keys" aria-label="Hide keyboard" title="Hide keyboard" onClick={hideKeyboard}>
        <Keyboard size={16} aria-hidden="true" /><ChevronDown size={12} aria-hidden="true" />
      </button>
      <Show when={more()}>
        <div class="format-more" id={moreId} role="group" aria-label="More formatting">
          <For each={moreTools()}>{(t) => toolButton(t, true)}</For>
        </div>
      </Show>
    </>
  );

  // `at` is where the bubble sits over the selection; null when docked.
  const toolbar = (at: () => { top: number; left: number; room: number } | null) => (
          <Portal>
            <div
              class="format-menu"
              classList={{ "show-keys": !!at() && showKeys(), docked: !at() }}
              data-bottom-chrome={at() ? undefined : ""}
              role="toolbar"
              aria-label="Formatting"
              ref={menuEl}
              style={at() ? { top: `${at()!.top}px`, left: `${at()!.left}px`, "max-width": `${at()!.room}px` } : undefined}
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
                <Show when={at()} fallback={dockedBar()}>
                <div class="format-groups">
                  <For each={BUTTONS}>{(group) => (
                    <span class="format-group">
                      <For each={group}>{(b) => formatButton(b, true)}</For>
                    </span>
                  )}</For>
                  <span class="format-group">
                    <button type="button" class="insert" aria-label="Insert" title="Insert (type / then Tab)" onClick={(e) => insertFromToolbar(e.currentTarget)}><Plus size={16} /> Insert</button>
                  </span>
                  <Show when={props.suggest?.ask}>
                    <span class="format-group">
                      <IconButton label="Ask about this" aria-disabled={(tick(), !view || view.state.selection.empty)} onClick={() => { if (view) openAsk(view); }}>
                        <MessageSquare size={16} />
                      </IconButton>
                    </span>
                  </Show>
                </div>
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
                anchor={at() ? menuEl! : null}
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
            anchor={open().anchor}
            group={(item, i) => (item.trigger && !insertItems()[i - 1]?.trigger ? "Link to" : undefined)}
            row={(item) => (
              <>
                <span class="ref-title">{item.label}</span>
                <Show when={item.trigger}><kbd class="ref-sub">{item.trigger}</kbd></Show>
              </>
            )}
            empty={<NothingMatches words={open().query} />}
          />
        </Portal>
      )}</Show>
      <Show when={tableMenu()}>{(m) => (
        <Portal>
          <div class="table-menu">
            <CaretMenu label="Table" items={m().actions} index={m().index} onHover={(i) => setTableMenu({ ...m(), index: i })} onPick={runTableAction} anchor={m().anchor} row={(a) => <span class="ref-title">{a.label}</span>} />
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
