import type { NoteEdit } from "../attachments";
import type { EditorState } from "prosemirror-state";
import type { Parsed } from "../editor/markdown_doc";
import type { RichOptions } from "../editor/rich";
import type { AttachmentLookup } from "../markdown";

// What the rich and source editors share. Imports no editor, so neither
// editor's chunk pulls in the other.

export type Open = (link: { wiki?: string; href?: string; text?: string }) => void;

export const firstLine = (text: string) => text.split("\n").map((l) => l.trim()).find(Boolean) ?? "";

// What each editor leaves as it closes, for the next one on the same note.
// `rest` is the text without its frontmatter, `undo` whether the next one
// takes over the undo list, and `source` is JSON.
export interface KeptEditors { rich?: { state: EditorState; parsed: Parsed; rest: string; undo: boolean }; source?: unknown; cursor?: boolean }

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

// Asked before text from outside the editor goes in as its new `body`.
export interface TakesText {
  // Whether it can go in now: not while an input method is open or something
  // is dragged or selected with the pointer, and first when typing pauses.
  ready(body: string): boolean;
  // Whether it changes the paragraph that the member's caret is in, where
  // `line` of the text becomes another one.
  touches(body: string, line: string): boolean;
}
