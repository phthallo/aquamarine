import { createEffect, on, onCleanup, onMount } from "solid-js";
import { EditorView, type EditorView as SourceView } from "@codemirror/view";
import { Transaction } from "@codemirror/state";
import { isolateHistory } from "@codemirror/commands";
import { ensureSyntaxTree, syntaxTree } from "@codemirror/language";
import { withBlock, withoutBlock } from "../drawing/block";
import { splitFrontmatter } from "../markdown";
import { openFence } from "../editor/markdown_doc";
import { changesParagraph, createSource, keepSource, syncSource } from "../editor/source";
import { refreshSourceSuggestions, sourceSuggestions } from "../editor/suggest_source";
import { watchPastes, type PasteHost } from "../editor/paste";
import { pasteOffersExtension } from "../editor/paste_source";
import type { Finder } from "../editor/find";
import { sourceFinder } from "../editor/find_source";
import { noteSuggestions, type SuggestSource } from "./note_suggestions";
import type { NoteEdit } from "../attachments";
import { referenceMarkdown } from "../references";
import { MENTION, referencePicker, WIKILINK_CLAIM, type ReferenceSource } from "./reference_picker";
import { noteLinkMarkdown } from "../note_links";
import { firstLine, type AttachmentSource, type KeptEditors, type TakesText } from "./page_editor_common";
import { sourceTextBefore, sourceTriggerHint } from "../editor/source_trigger";
import { COARSE, useMedia } from "../ui/responsive";
import "../styles/later/note_editor.css";
import "../styles/later/note_text.css";

// Source mode: the whole body, frontmatter included, as Markdown text.
export function SourceEditor(props: { body: string; onBody: (body: string) => void; references?: ReferenceSource | null; suggest?: SuggestSource | null; paste?: PasteHost | null; attachments?: AttachmentSource | null; suggestRef?: (openAtCaret: () => void) => void; ref?: (focus: (start?: boolean) => void) => void; findRef?: ((finder: Finder | null) => void) | undefined; onTop?: () => void; kept?: KeptEditors; takeRef?: ((takes: TakesText | null) => void) | undefined }) {
  let host!: HTMLDivElement;
  let view: SourceView | undefined;
  // Auto makes no records from lines that a replacement changed.
  const find = sourceFinder((change) => suggestions.outside(change));
  const coarse = useMedia(COARSE);
  const suggestions = noteSuggestions(() => props.suggest ?? null, {
    link(from, to, link) {
      if (!view || view.state.sliceDoc(from, to).includes("\n")) return null;
      view.dispatch({ changes: { from, to, insert: link.markdown }, scrollIntoView: true, userEvent: "input.complete" });
      return {};
    },
    unlink(markdown, text, near) {
      const doc = view?.state.doc.toString() ?? "";
      const after = doc.indexOf(markdown, near);
      const at = after >= 0 ? after : doc.indexOf(markdown);
      // A link beside other words, and not over them, came with a space.
      const to = at + markdown.length + (!text && doc[at + markdown.length] === " " ? 1 : 0);
      if (at >= 0) view!.dispatch({ changes: { from: at, to, insert: text } });
    },
    relink(markdown, link) {
      const at = view?.state.doc.toString().indexOf(markdown) ?? -1;
      if (at >= 0) view!.dispatch({ changes: { from: at, to: at + markdown.length, insert: link.markdown }, annotations: Transaction.addToHistory.of(false) });
    },
    text: (from, to) => view?.state.sliceDoc(from, to) ?? "",
    markdown: true,
    caret: () => view?.state.selection.main.head ?? null,
    anchor: (pos) => {
      const c = view!.coordsAtPos(pos);
      return c ? new DOMRect(c.left, c.top, 0, c.bottom - c.top) : null;
    },
    block: (pos) => {
      if (!view || pos > view.state.doc.length) return null;
      const { node } = view.domAtPos(pos);
      return (node instanceof HTMLElement ? node : node.parentElement)?.closest<HTMLElement>(".cm-line") ?? null;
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
  const paste = watchPastes(() => props.paste ?? null, () => props.suggest ?? null, {
    caret: () => {
      const c = view?.coordsAtPos(view.state.selection.main.head);
      return c ? new DOMRect(c.left, c.top, 0, c.bottom - c.top) : null;
    },
    dom: () => view?.dom ?? null,
    body: () => view?.state.doc.toString() ?? props.body,
    // Only the changed span, so the caret and the undo list stay.
    setBody: (body) => {
      if (!view) { props.onBody(body); return; }
      const now = view.state.doc.toString();
      let start = 0;
      while (start < now.length && start < body.length && now[start] === body[start]) start++;
      let end = now.length;
      let to = body.length;
      while (end > start && to > start && now[end - 1] === body[to - 1]) { end--; to--; }
      if (start === end && start === to) return;
      view.dispatch({ changes: { from: start, to: end, insert: body.slice(start, to) }, annotations: isolateHistory.of("full") });
    },
    inCode: () => {
      if (!view) return false;
      const before = view.state.sliceDoc(0, view.state.selection.main.head);
      return (before.match(/^\s*(?:```|~~~)/gm)?.length ?? 0) % 2 === 1;
    },
    focus: () => view?.focus()
  });
  const picker = referencePicker(() => props.references ?? null, (from, to, claim, match, expect) => {
    if (!view) return;
    if (expect != null && (from < 0 || to > view.state.doc.length || view.state.sliceDoc(from, to) !== expect)) return;
    const insert = claim === WIKILINK_CLAIM ? noteLinkMarkdown(match.title) : `${referenceMarkdown(claim.prefix, match.saved ?? match.title, claim.extensionId, match.id)} `;
    view.dispatch({ changes: { from, to, insert }, selection: { anchor: from + insert.length }, scrollIntoView: true, userEvent: "input.complete" });
    view.focus();
  });
  // The line up to the cursor, outside code and addresses.
  function typed(v: SourceView) {
    const head = v.state.selection.main;
    const before = sourceTextBefore(v.state);
    if (before == null || !v.hasFocus) return null;
    return {
      before,
      from: (length: number) => head.head - length,
      to: head.head,
      coords: (pos: number) => v.coordsAtPos(pos),
      context: v.dom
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
    },
    insertBlock(markdown) {
      if (!view) return;
      const { doc, selection } = view.state;
      let at = doc.length;
      if (props.kept?.cursor) {
        // After the whole block that the cursor is in, and after the properties.
        let block = (ensureSyntaxTree(view.state, doc.length, 200) ?? syntaxTree(view.state)).resolve(selection.main.head, -1);
        while (block.parent?.parent) block = block.parent;
        at = Math.max(doc.lineAt(selection.main.head).to, block.parent ? doc.lineAt(block.to).to : 0, splitFrontmatter(doc.toString())[0].length);
      }
      const above = doc.sliceString(0, at);
      const before = withBlock(above, markdown, openFence(splitFrontmatter(above)[1])), rest = doc.sliceString(at);
      const insert = before.slice(at, rest.startsWith("\n") ? -1 : undefined) + (/^\n?(\n|$)/.test(rest) ? "" : "\n");
      view.dispatch({ changes: { from: at, insert }, annotations: isolateHistory.of("full"), effects: EditorView.scrollIntoView(at + insert.indexOf(markdown)) });
    },
    removeBlock(markdown) {
      const body = view?.state.doc.toString() ?? "";
      const next = withoutBlock(body, markdown);
      if (!view || next == null) return false;
      let from = 0;
      while (from < next.length && body[from] === next[from]) from++;
      view.dispatch({ changes: { from, to: from + body.length - next.length, insert: "" }, annotations: isolateHistory.of("full") });
      return true;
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

  // Up from the first line, as wrapped on screen.
  function topKey(e: KeyboardEvent) {
    if (e.key !== "ArrowUp" || e.shiftKey || e.ctrlKey || e.metaKey || e.altKey || !view || !props.onTop) return false;
    const { main } = view.state.selection;
    if (!main.empty || view.state.doc.lineAt(main.head).number > 1) return false;
    const first = view.coordsAtPos(0);
    const caret = view.coordsAtPos(main.head, main.assoc < 0 ? -1 : 1);
    if (!first || !caret || caret.top >= first.bottom) return false;
    e.preventDefault();
    props.onTop();
    return true;
  }

  onMount(() => {
    view = createSource(host, props.body, {
      placeholder: "Write in Markdown. [[Link]] notes, #tag lines, > [!note] callouts.",
      // The editor's line breaks are \n: text from outside with others is not an edit.
      onChange: (doc) => { if (doc !== props.body.replace(/\r\n?/g, "\n")) props.onBody(doc); },
      onFiles: props.attachments ? addFiles : undefined,
      kept: props.kept?.source,
      onKey: (e) => picker.key(e) || suggestions.key(e) || topKey(e),
      onCursor: (v) => picker.update(typed(v)),
      extensions: [find.extension, pasteOffersExtension(paste), sourceSuggestions(suggestions.hooks),
        // Only the lines near the window are drawn; the rest get their dots as they are scrolled to.
        EditorView.updateListener.of((u) => { if (u.viewportChanged || u.geometryChanged) suggestions.measure(); }),
        sourceTriggerHint({ chars: () => picker.chars(), shown: () => !coarse(), onOpen: (v) => picker.openHere(typed(v)) }),
        // "@" over a selection asks an agent about it (G38) and keeps the text.
        EditorView.inputHandler.of((v, from, to, text) => text === MENTION && from !== to
          && picker.askOn({ text: v.state.sliceDoc(from, to), coords: () => v.coordsAtPos(from), context: v.dom }))]
    });
    let pressed = false;
    const press = () => { pressed = true; };
    const letGo = () => { pressed = false; };
    view.contentDOM.addEventListener("pointerdown", press);
    for (const type of ["pointerup", "pointercancel", "dragend", "drop"]) window.addEventListener(type, letGo, true);
    onCleanup(() => { for (const type of ["pointerup", "pointercancel", "dragend", "drop"]) window.removeEventListener(type, letGo, true); });
    props.takeRef?.({
      ready: () => !view || !(view.composing || pressed),
      touches: (body) => !!view?.hasFocus && changesParagraph(view.state, body.replace(/\r\n?/g, "\n"))
    });
    onCleanup(() => props.takeRef?.(null));
    // Text changed since the kept state was stored.
    suggestions.outside(() => syncSource(view!, props.body));
    view.contentDOM.addEventListener("focus", () => { if (props.kept) props.kept.cursor = true; });
    view.contentDOM.addEventListener("blur", (e) => { if (!suggestions.holdsFocus(e.relatedTarget)) suggestions.close(); });
    const scrolled = (e: Event) => suggestions.scrolled(e.target);
    document.addEventListener("scroll", scrolled, true);
    onCleanup(() => document.removeEventListener("scroll", scrolled, true));
    const stopEditing = props.attachments?.editing(noteEdit);
    if (stopEditing) onCleanup(stopEditing);
    props.ref?.((start) => {
      if (start) view?.dispatch({ selection: { anchor: 0 }, scrollIntoView: true });
      view?.focus();
    });
    props.findRef?.(find.finder);
    onCleanup(() => props.findRef?.(null));
  });
  createEffect(on(() => props.body, (body) => { if (view) suggestions.outside(() => syncSource(view!, body)); }, { defer: true }));
  onCleanup(() => {
    if (view && props.kept) props.kept.source = keepSource(view, !suggestions.undoRemoves());
    view?.destroy();
    view = undefined;
  });
  return <><div class="source-host" ref={host} />{picker.view}{suggestions.view}</>;
}
