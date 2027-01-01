import { quotedDays } from "../format";
import { withoutFrontmatter } from "../markdown";
import type { NoteEdit } from "./note_edit";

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
  // A line that an agent edits because the member asked for it (note_edit.ts).
  edit?: boolean;
  writer: { kind: WriterKind; name: string | null };
}

export interface MarksPage { seen_at: string | null; unseen: number; marks: Mark[]; edit?: NoteEdit | null }

// One block of the note that has marks: its place among the note's blocks
// (shownBlocks), its text as shown, the runs of words the changes added to
// it, and the marks, oldest first.
export interface MarkedBlock {
  index: number;
  text: string;
  added: string[];
  marks: Mark[];
  // What the block said before each change that rewrote it.
  was: Map<Mark, string>;
}

// The start of a list item: its bullet, or the `.` or `)` after its number. A
// line of only bullets is a rule.
const ITEM = /^ {0,3}(?!(?:[-*]\s*){3,}$)(?:([-+*])|\d{1,9}([.)]))(?:\s{1,4}|$)/;

// A Markdown body cut into the blocks the rich editor and the reading view
// show as one element each: paragraphs, headings, lists, quotes and fenced
// code. A list may have blank lines between its items and inside them.
export function blocks(body: string): string[] {
  const out: string[] = [];
  let current: string[] = [];
  let fence: string | null = null;
  // The list `current` is, with the indent of its last item's text.
  let list: { bullet: string; indent: number } | null = null;
  let blank = false;
  const flush = () => { if (current.length) out.push(current.join("\n")); current = []; list = null; };
  for (const line of withoutFrontmatter(body).split("\n")) {
    const open = /^\s*(```|~~~)/.exec(line);
    if (fence) {
      current.push(line);
      if (open && open[1] === fence) { fence = null; if (!list) flush(); }
      continue;
    }
    if (!line.trim()) { blank = true; if (!list) flush(); continue; }
    const item = ITEM.exec(line), bullet = item && (item[1] ?? item[2]);
    const inside = !!list && /^\s*/.exec(line)![0].replace(/\t/g, "    ").length >= list.indent;
    const goesOn = inside || (!!list && bullet === list.bullet);
    if (blank && !goesOn) flush();
    blank = false;
    if (open) { if (!inside) flush(); fence = open[1]; current.push(line); continue; }
    if (/^#{1,6}\s/.test(line)) { flush(); out.push(line); continue; }
    if (item && !inside && (list || !current.length)) list = { bullet: bullet!, indent: item[0].length };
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

// For each item of `b`, the index of the item of `a` it stayed the same as,
// or -1, by their longest common subsequence.
function matches(a: string[], b: string[]): number[] {
  const out = new Array<number>(b.length).fill(-1);
  // Lists this long are rare; past this nothing counts as the same.
  if (a.length * b.length > 250_000) return out;
  const table: number[][] = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      table[i][j] = a[i] === b[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  let i = 0, j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) out[j++] = i++;
    else if (table[i + 1][j] >= table[i][j + 1]) i++;
    else j++;
  }
  return out;
}

// As `matches`, for blocks: one that only moved also stayed the same.
function sameBlocks(before: string[], after: string[]): number[] {
  // Most of a note stays, so only its changed middle is compared.
  const least = Math.min(before.length, after.length);
  let top = 0, end = 0;
  while (top < least && before[top] === after[top]) top++;
  while (end < least - top && before[before.length - 1 - end] === after[after.length - 1 - end]) end++;
  const middle = matches(before.slice(top, before.length - end), after.slice(top, after.length - end));
  const out = after.map((_, j) => {
    if (j < top) return j;
    if (j >= after.length - end) return j - after.length + before.length;
    return middle[j - top] < 0 ? -1 : middle[j - top] + top;
  });
  const used = new Set(out);
  after.forEach((text, j) => {
    if (out[j] >= 0) return;
    const i = before.findIndex((t, i) => t === text && !used.has(i));
    if (i >= 0) { out[j] = i; used.add(i); }
  });
  return out;
}

// The runs of words in `after` that are not in `before`.
export function addedRuns(before: string, after: string): string[] {
  const same = matches(words(before).map(key), words(after).map(key));
  const runs: string[][] = [];
  words(after).forEach((word, j) => {
    if (same[j] >= 0) return;
    if (j && same[j - 1] < 0) runs[runs.length - 1].push(word);
    else runs.push([word]);
  });
  return runs.map((run) => run.join(" "));
}

const shared = (a: string, b: string) => {
  const set = new Set(words(a));
  return words(b).filter((w) => set.has(w)).length;
};

// A note's blocks as a reader sees them, in order.
export const shownBlocks = (body: string) => blocks(body).map(plain).filter(Boolean);

// The blocks of `after` that differ from `before`, each with what was added
// to the block it was, among those that didn't stay.
function changedBlocks(before: string[], after: string[]): { index: number; text: string; added: string[]; was: string }[] {
  const same = sameBlocks(before, after);
  const stayed = new Set(same);
  const gone = before.filter((_, i) => !stayed.has(i));
  return after.flatMap((text, index) => {
    if (same[index] >= 0) return [];
    let best = "", score = 0;
    for (const o of gone) { const s = shared(o, text); if (s > score) { score = s; best = o; } }
    return [{ index, text, added: addedRuns(best, text), was: best }];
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

const ownText = (mark: Mark, key = "text") => { const value = mark.arguments[key]; return typeof value === "string" ? value : ""; };

// The block that has more than half of the words of `text`, or -1.
function nearest(shown: string[], text: string) {
  let near = -1, kept = words(text).length / 2;
  shown.forEach((s, i) => { const n = shared(s, text); if (n > kept) { kept = n; near = i; } });
  return near;
}

// Every block with marks, in the order of the note. Each change is read
// against the text it left, so what anyone wrote later is not put down to
// it. When the text it left is unknown, the block it names is marked, or the
// ones that differ from the next change's text before it (or the note as it
// is), with no added words, since those may be someone else's. A change to a
// sealed note marks the block it names, or the first one.
export function markBlocks(body: string, marks: Mark[]): MarkedBlock[] {
  const shown = shownBlocks(body);
  // A note that was emptied still lists its changes, on its empty first line.
  if (!shown.length) shown.push("");
  const at = new Map<number, MarkedBlock>();
  const put = (index: number, mark: Mark, added: string[], was = "") => {
    if (index < 0 || index >= shown.length) return;
    const block: MarkedBlock = at.get(index) ?? { index, text: shown[index], added: [], marks: [], was: new Map() };
    for (const run of added) if (!block.added.includes(run) && shown[index].includes(run)) block.added.push(run);
    if (!block.marks.includes(mark)) block.marks.push(mark);
    if (was) block.was.set(mark, was);
    at.set(index, block);
  };
  const about = (mark: Mark) => {
    const text = aboutText(mark);
    return text ? shown.findIndex((s) => s.includes(text)) : -1;
  };
  const changes = marks.filter((m) => m.kind === "change");
  for (const [i, mark] of changes.entries()) {
    if (mark.edit) {
      const wrote = ownText(mark), was = mark.tool === INSERT_AFTER ? "" : ownText(mark, "line");
      const texts = shownBlocks(wrote);
      let last = -1;
      for (const text of texts.length ? texts : [""]) {
        const found = text ? shown.findIndex((s, i) => i > last && s.includes(text)) : -1;
        // Edited since: the block that kept the most of its words.
        last = found >= 0 ? found : text ? nearest(shown, text) : -1;
        if (last >= 0) put(last, mark, addedRuns(plain(was), text), plain(was));
      }
      if (![...at.values()].some((b) => b.marks.includes(mark))) put(0, mark, [], plain(was));
      continue;
    }
    const named = mark.after == null ? about(mark) : -1;
    if (mark.before == null || named >= 0) { put(Math.max(0, named), mark, []); continue; }
    const after = shownBlocks(mark.after ?? changes.slice(i + 1).find((m) => m.before != null)?.before ?? body);
    const found = changedBlocks(shownBlocks(mark.before), after);
    const same = sameBlocks(after, shown);
    let placed = false;
    for (const block of found) {
      // The block as it now reads, which a later edit may have changed: of
      // the blocks that are not another one of `after`, the one that kept the
      // most of its words, and more than half of them. Of several that kept as
      // many, the one with the most of its neighbours unchanged.
      let near = same.indexOf(block.index), kept = words(block.text).length / 2, beside = 0;
      if (near < 0) shown.forEach((s, i) => {
        const n = same[i] < 0 ? shared(s, block.text) : 0;
        if (n < kept || (near < 0 && n === kept)) return;
        const unchanged = [-1, 1].filter((d) => {
          const was = block.index + d, is = i + d;
          return was < 0 || was >= after.length ? is < 0 || is >= shown.length : same[is] === was;
        }).length;
        if (n > kept || unchanged > beside) { kept = n; near = i; beside = unchanged; }
      });
      if (near >= 0) { put(near, mark, mark.after == null ? [] : block.added, block.was); placed = true; }
    }
    if (!placed) put(0, mark, []);
  }
  for (const mark of marks.filter((m) => m.kind === "suggestion")) {
    const index = about(mark);
    put(index >= 0 ? index : shown.length - 1, mark, []);
  }
  return [...at.entries()].sort((a, b) => a[0] - b[0]).map(([, block]) => block);
}

// The element that shows the block at `index` of the note's blocks `texts`:
// the same words, or failing that the first words. When several blocks read
// so it is the one with the same place among them. There is none when the
// elements that read so are not as many as the blocks: the source view draws
// one element per line, and of a long note only the lines near the screen.
// Compared without spaces, since a list's element has none between its items.
export const findBlock = (elements: Iterable<Element>, texts: string[], index: number) => blockFinder(elements, texts)(index);

// `findBlock` for several blocks of one note, whose text is read once.
export function blockFinder(elements: Iterable<Element>, texts: string[]) {
  const bare = (t: string | null | undefined) => (t ?? "").replace(/\s+/g, "");
  const list = [...elements].map((el) => ({ el, text: bare(el.textContent) }));
  const all = texts.map(bare);
  return (index: number) => elementOfBlock(list, all, index);
}

function elementOfBlock(list: { el: Element; text: string }[], all: string[], index: number): Element | null {
  const text = all[index] ?? "", start = text.slice(0, 40);
  // Undefined when no element reads so.
  const find = (reads: (t: string) => boolean) => {
    const found = list.filter((e) => reads(e.text));
    if (!found.length) return undefined;
    return found.length === all.filter(reads).length ? found[all.slice(0, index).filter(reads).length].el : null;
  };
  const same = find((t) => t === text);
  if (same !== undefined) return same;
  return (start.length >= 8 ? find((t) => t.startsWith(start)) : null) ?? null;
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
const MARK_BESIDE = 42;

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
