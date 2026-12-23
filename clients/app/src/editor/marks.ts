import { quotedDays } from "../format";
import { withoutFrontmatter } from "../markdown";

// Change marks (G9): which blocks of a note an agent's changes touched, and
// the words each added. Neither editor is imported: the marks find their
// blocks in whatever the note is shown with (rich, source or reading view)
// by their text, and draw over it without changing the document.

export type WriterKind = "agent" | "workflow" | "mcp" | "ai";

export interface Mark {
  id: string;
  run_id: string | null;
  kind: "change" | "suggestion";
  status: string;
  tool: string;
  summary: string;
  arguments: Record<string, unknown>;
  // The note's text before the change, when the server could read it.
  before: string | null;
  // Its text right after the change, when the server still has it.
  after?: string | null;
  depends_on: string[];
  at: string;
  seen: boolean;
  writer: { kind: WriterKind; name: string | null };
}

export interface MarksPage { seen_at: string | null; unseen: number; marks: Mark[] }

// One block of the note that has marks: its text as shown, the runs of
// words the changes added to it, and the marks, oldest first.
export interface MarkedBlock {
  text: string;
  added: string[];
  marks: Mark[];
}

// A Markdown body cut into the blocks both editors show as one element
// each: paragraphs, headings, lists, quotes and fenced code.
export function blocks(body: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  const flush = () => { if (current.length) out.push(current.join("\n")); current = []; };
  for (const line of withoutFrontmatter(body).split("\n")) {
    const open = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      current.push(line);
      if (open && open[1] === fence) { fence = null; flush(); }
      continue;
    }
    if (open) { flush(); fence = open[1]; current.push(line); continue; }
    if (!line.trim()) { flush(); continue; }
    if (/^#{1,6}\s/.test(line)) { flush(); out.push(line); continue; }
    current.push(line);
  }
  flush();
  return out;
}

// A block's text as a reader sees it, without Markdown syntax.
export function plain(block: string): string {
  return block
    .split("\n")
    .map((line) => line
      .replace(/^\s*(```|~~~).*$/, "")
      .replace(/^#{1,6}\s+/, "")
      .replace(/^\s*>\s?/, "")
      .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/, ""))
    .join(" ")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[\[([^\]|]+)\|([^\]]+)\]\]/g, "$2")
    .replace(/\[\[([^\]]+)\]\]/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__|~~|`)/g, "")
    .replace(/(^|[\s(])[*_](\S(?:.*?\S)?)[*_](?=[\s).,;:!?]|$)/g, "$1$2")
    .replace(/\s+/g, " ")
    .trim();
}

const words = (text: string) => text.split(" ").filter(Boolean);
// Punctuation next to a word does not make it a new word: "library," and
// "library" are the same.
const key = (word: string) => word.replace(/^[("'“‘]+|[)"'”’.,;:!?]+$/g, "").toLowerCase() || word;

// The runs of words in `after` that are not in `before`, by the longest
// common subsequence of their words.
export function addedRuns(before: string, after: string): string[] {
  const a = words(before).map(key), b = words(after).map(key);
  const shown = words(after);
  if (!a.length) return b.length ? [shown.join(" ")] : [];
  // Long blocks are rare; past this the whole block counts as changed.
  if (a.length * b.length > 250_000) return [shown.join(" ")];
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const runs: string[] = [];
  let run: string[] = [];
  let i = 0, j = 0;
  while (j < b.length) {
    if (i < a.length && a[i] === b[j]) { if (run.length) runs.push(run.join(" ")); run = []; i++; j++; }
    else if (i < a.length && table[i + 1][j] >= table[i][j + 1]) i++;
    else { run.push(shown[j]); j++; }
  }
  if (run.length) runs.push(run.join(" "));
  return runs;
}

const shared = (a: string, b: string) => {
  const set = new Set(words(a));
  return words(b).filter((w) => set.has(w)).length;
};

// The blocks of `after` that differ from `before`, each with what was added.
export function changedBlocks(before: string, after: string): { text: string; added: string[] }[] {
  const old = blocks(before).map(plain).filter(Boolean);
  const kept = new Set(old);
  return blocks(after).map(plain).filter((text) => text && !kept.has(text)).map((text) => {
    let best = "", score = 0;
    for (const o of old) { const s = shared(o, text); if (s > score) { score = s; best = o; } }
    return { text, added: addedRuns(best, text) };
  });
}

// The text a suggestion is about, read from its arguments where it names
// one (a task proposed from a line names it in `source_text`); otherwise
// the note's last block.
function aboutText(mark: Mark): string | null {
  for (const key of ["after", "line", "quote", "heading", "text", "source_text"]) {
    const value = mark.arguments[key];
    if (typeof value === "string" && value.trim()) return plain(value.split("\n")[0]);
  }
  return null;
}

// Every block with marks, in the order of the note. Each change is read
// against the text it left, so what anyone wrote later is not put down to
// it. When the text it left is unknown, the block it names is marked, or the
// ones that differ from the next change's text before it (or the note as it
// is), with no added words, since those may be someone else's. A change to a
// sealed note marks the block it names, or the first one.
export function markBlocks(body: string, marks: Mark[]): MarkedBlock[] {
  const shown = blocks(body).map(plain).filter(Boolean);
  // A note that was emptied still lists its changes, on its empty first line.
  if (!shown.length) shown.push("");
  const at = new Map<number, MarkedBlock>();
  const put = (index: number, mark: Mark, added: string[]) => {
    if (index < 0 || index >= shown.length) return;
    const block = at.get(index) ?? { text: shown[index], added: [], marks: [] };
    for (const run of added) if (!block.added.includes(run) && shown[index].includes(run)) block.added.push(run);
    if (!block.marks.includes(mark)) block.marks.push(mark);
    at.set(index, block);
  };
  const about = (mark: Mark) => {
    const text = aboutText(mark);
    return text ? shown.findIndex((s) => s.includes(text)) : -1;
  };
  const changes = marks.filter((m) => m.kind === "change");
  for (const [i, mark] of changes.entries()) {
    const named = mark.after == null ? about(mark) : -1;
    if (mark.before == null || named >= 0) { put(Math.max(0, named), mark, []); continue; }
    const after = mark.after ?? changes.slice(i + 1).find((m) => m.before != null)?.before ?? body;
    const found = changedBlocks(mark.before, after);
    let placed = false;
    for (const block of found) {
      // The block as it now reads, which a later edit may have changed: the
      // one that kept the most of its words, and more than half of them.
      let near = shown.indexOf(block.text), kept = words(block.text).length / 2;
      if (near < 0) shown.forEach((s, i) => { const n = shared(s, block.text); if (n > kept) { kept = n; near = i; } });
      if (near >= 0) { put(near, mark, mark.after == null ? [] : block.added); placed = true; }
    }
    if (!placed) put(0, mark, []);
  }
  for (const mark of marks.filter((m) => m.kind === "suggestion")) {
    const index = about(mark);
    put(index >= 0 ? index : shown.length - 1, mark, []);
  }
  return [...at.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block);
}

// The element in `blocks` that shows `text`: the same words, or failing
// that the one that starts with its first words.
export function findBlock(elements: Iterable<Element>, text: string): Element | null {
  const norm = (el: Element) => (el.textContent ?? "").replace(/\s+/g, " ").trim();
  const list = [...elements];
  const exact = list.find((el) => norm(el) === text);
  if (exact) return exact;
  const start = text.slice(0, 40);
  return list.find((el) => start.length >= 8 && norm(el).startsWith(start)) ?? null;
}

// Text ranges of each run inside `el`, for the CSS highlight that underlines
// added words. Runs are matched in the element's text, across inline
// elements such as links.
export function rangesOf(el: Element, runs: string[]): Range[] {
  const doc = el.ownerDocument;
  const walker = doc.createTreeWalker(el, NodeFilter.SHOW_TEXT);
  const nodes: { node: Text; start: number }[] = [];
  let text = "";
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    nodes.push({ node: n as Text, start: text.length });
    text += (n as Text).data;
  }
  const locate = (offset: number) => {
    let i = nodes.length - 1;
    while (i > 0 && nodes[i].start > offset) i--;
    return { node: nodes[i].node, offset: offset - nodes[i].start };
  };
  const out: Range[] = [];
  for (const run of runs) {
    // Whitespace in the element may differ from the run's single spaces.
    const pattern = new RegExp(run.split(" ").map((w) => w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("\\s+"));
    const found = pattern.exec(text);
    if (!found || !nodes.length) continue;
    const range = doc.createRange();
    const from = locate(found.index), to = locate(found.index + found[0].length);
    range.setStart(from.node, from.offset);
    range.setEnd(to.node, to.offset);
    out.push(range);
  }
  return out;
}

// The least right margin, beside the text, that has room for marks.
export const MARGIN = 48;
// From the text's right edge to the middle of a mark, whose button is 24px.
export const MARK_X = 18;
// The middle of a mark on a line that has a dot of the AI's proposals too.
export const MARK_BESIDE = 42;

// Where a mark at the height `y` goes past the text's right edge: to the
// right of the nearest dot of the AI's proposals when that is on its line,
// as far as the button fits in the `free` px of margin.
export function markPlace(y: number, dots: number[], free: number): { x: number; y: number } {
  const near = dots.reduce<number | null>((best, at) => (best == null || Math.abs(at - y) < Math.abs(best - y) ? at : best), null);
  return near != null && Math.abs(near - y) <= 12 ? { x: Math.min(MARK_BESIDE, free - 12), y: near } : { x: MARK_X, y };
}

// The other suggestions in the same margin (note_suggestions.tsx): rows with
// labels from ROWS_AT, only dots below it. A narrow pane leaves less margin than
// the dots need: they move left into the text column's padding rather than
// past the pane's edge, which would give the pane a horizontal scrollbar. A
// margin wide enough for change marks puts the dots past the marks' lane.
export const ROWS_AT = 180;
// Where a docked card starts past the text: clear of the dots' focus rings.
export const DOCK_LEFT = MARK_X + 14;
const ROWS_LEFT = MARK_BESIDE + 6;
const ROW_WIDTH = 220;
const DOT_WIDTH = 16;
const DOT_EDGE = 4;

// Where the suggestions' lane starts past the text's right edge, and how
// wide it is, given `free` px from that edge to the pane's.
export function suggestionLane(free: number): { mode: "rows" | "dots"; left: number; width: number } {
  if (free >= ROWS_AT) return { mode: "rows", left: ROWS_LEFT, width: Math.min(ROW_WIDTH, free - ROWS_LEFT - 16) };
  return { mode: "dots", left: Math.min(free >= MARGIN ? MARK_X + 12 : 6, free - DOT_WIDTH - DOT_EDGE), width: DOT_WIDTH };
}

// Sent to the rich editor's element with the blocks that have a mark and
// each mark's element id, for the editor to point the block at its mark
// with aria-describedby (rich.ts describedBlocks). Its own DOM is redrawn
// by the editor, so the marks never set the attribute on it themselves.
export const DESCRIBE_EVENT = "marks-describe";
export interface Described { el: Element; id: string }

// The writer's hue, as Activity shows it (activity.ts writerHue), lighter
// on dark themes.
export function markHue(kind: WriterKind) {
  return kind === "workflow" ? "var(--mark-workflow)" : kind === "mcp" ? "var(--mark-mcp)" : "var(--mark-agent)";
}

const PAST: Record<string, string> = {
  Add: "Added", Append: "Appended", Change: "Changed", Complete: "Completed", Delete: "Deleted", Edit: "Edited",
  Link: "Linked", Move: "Moved", Rename: "Renamed", Reopen: "Reopened", Replace: "Replaced", Update: "Updated"
};

// A line change's summary without the note it is shown in, nor the line,
// which the mark sits beside: "Edit “Trip”: “Budget is 450”" reads "Edit a
// line" (toolbox.rs words these).
function inNote(mark: Mark) {
  if (mark.tool === INSERT_AFTER) return mark.summary.replace(/^Add to “[^”]*”: “.*”$/s, "Add a line");
  if (mark.tool !== "notes_replace_line") return mark.summary;
  return mark.summary
    .replace(/^Link a line of “[^”]*” to /, "Link a line to ")
    .replace(/^Edit “[^”]*”: “.*”$/s, "Edit a line");
}

// What a change did, in the past tense: "Add a line" reads "Added a
// line". A suggestion has not happened, so it keeps its wording.
export function markSummary(mark: Mark) {
  const summary = quotedDays(inNote(mark));
  if (mark.kind !== "change") return summary;
  const [verb = "", ...rest] = summary.split(" ");
  const past = PAST[verb];
  return past ? [past, ...rest].join(" ") : summary;
}

// For a suggestion, the text it would add or write.
export function proposedText(mark: Mark) {
  const value = mark.arguments.text ?? mark.arguments.line;
  return typeof value === "string" ? plain(value.split("\n")[0]) : null;
}

// New text an agent asked in place would add below a line (G38).
export const INSERT_AFTER = "notes_insert_after";

// A suggestion's buttons and the notices after them. A line the notes
// agents would replace says what it does: "Link" for a mention made a
// link, "Update line" otherwise.
export function suggestionActions(mark: Mark) {
  if (mark.tool === INSERT_AFTER) return { accept: "Insert below", skip: "Discard", accepted: "Inserted", skipped: "Discarded" };
  if (mark.tool !== "notes_replace_line") return { accept: "Add", skip: "Dismiss", accepted: "Added", skipped: "Dismissed" };
  return typeof mark.arguments.link === "string" && mark.arguments.link
    ? { accept: "Link", skip: "Ignore", accepted: "Linked", skipped: "Ignored" }
    : { accept: "Update line", skip: "Ignore", accepted: "Updated", skipped: "Ignored" };
}

// What a popover says was done or is proposed. A line update shows the
// line as it would read; everything else its summary.
export function suggestionWhat(mark: Mark) {
  if (mark.kind === "suggestion" && mark.tool === "notes_replace_line" && !mark.arguments.link) return proposedText(mark) ?? quotedDays(mark.summary);
  return markSummary(mark);
}

// Why a suggestion was made, when it says: "Newer: Venue confirmed (12 Dec)".
export function suggestionReason(mark: Mark) {
  const reason = mark.arguments.reason;
  return mark.kind === "suggestion" && typeof reason === "string" && reason.trim() ? reason.trim() : null;
}

export function writerName(mark: Mark) {
  return mark.writer.name ?? (mark.writer.kind === "mcp" ? "MCP client" : "AI");
}
