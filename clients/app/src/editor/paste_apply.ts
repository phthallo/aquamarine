import { CORE } from "../link_search";
import { referenceOver, unescaped } from "../references";
import { listLine } from "./paste_detect";

// The note changes a picked paste offer makes, on the note's Markdown. Each
// change is kept as the text before and after it, so Undo can put the text
// back while the rest of the note has moved on.

export interface Swap { before: string; after: string }

const FENCE = /^\s*(?:```|~~~)/;
// The rich editor writes some punctuation escaped ("\*", "1\.").
const asRead = (s: string) => unescaped(s).trim();
// A line's words without escapes or a list marker.
const words = (line: string) => {
  const plain = asRead(line);
  return listLine(plain).text || plain;
};
// The same words with their escapes and formatting.
const wordsAsWritten = (line: string) => {
  const plain = words(line);
  let at = 0;
  while (at < line.length && asRead(line.slice(at)) !== plain) at++;
  return line.slice(at) || line;
};

// Indexes of the lines outside code that read as `text`, with or without a
// list marker, and link no record yet.
function linesOf(lines: string[], text: string): number[] {
  const want = asRead(text);
  const out: number[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (FENCE.test(line)) { fenced = !fenced; return; }
    if (fenced || line.includes("](aquamarine:")) return;
    if (words(line) === want) out.push(i);
  });
  return out;
}

// Each item's line becomes a task box linking its task. A line found
// more than once, or not at all, is left as it is.
export function linkTaskLines(body: string, items: { text: string; id: string }[]): { body: string; swaps: Swap[] } {
  const lines = body.split("\n");
  const swaps: Swap[] = [];
  for (const item of items) {
    const at = linesOf(lines, item.text);
    if (at.length !== 1) continue;
    const before = lines[at[0]];
    const indent = /^\s*/.exec(before)![0];
    const after = `${indent}- [ ] ${referenceOver(wordsAsWritten(before), CORE, `task-${item.id}`)}`;
    lines[at[0]] = after;
    swaps.push({ before, after });
  }
  return { body: lines.join("\n"), swaps };
}

// Puts back the text each swap replaced, where its replacement is still
// in the note exactly once.
export function swapBack(body: string, swaps: Swap[]): string {
  let out = body;
  for (const s of swaps) {
    const at = out.indexOf(s.after);
    if (at < 0 || out.indexOf(s.after, at + 1) >= 0) continue;
    out = out.slice(0, at) + s.before + out.slice(at + s.after.length);
  }
  return out;
}

export interface PageMeta { title: string | null; description: string | null; site_name: string | null }

const MAX_TITLE = 200;
const MAX_DESCRIPTION = 300;

// Outside text as one line of Markdown that shows as written: no links,
// emphasis, HTML or line breaks of its own.
export function quoted(text: string | null, max: number) {
  const flat = (text ?? "").replace(/\s+/g, " ").trim();
  const cut = flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
  return cut.replace(/[\\`*_[\]<>#|~!]/g, "\\$&");
}

// An address as the target of a Markdown link.
export const linkTarget = (url: string) => url.replace(/[()<>\s]/g, (c) => `%${c.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")}`);

// A link card: a callout of type "link" marked untrusted, since its words
// come from the page, with the page's title linking the address and its
// description under it.
export function cardMarkdown(url: string, meta: PageMeta): string {
  const host = new URL(url).hostname.replace(/^www\./, "");
  const title = quoted(meta.title, MAX_TITLE) || quoted(meta.site_name, MAX_TITLE) || host;
  const description = quoted(meta.description, MAX_DESCRIPTION);
  return [`> [!link|untrusted] [${title}](${linkTarget(url)})`, ...(description ? [`> ${description}`] : [])].join("\n");
}

const LINKED = /^\[([^\]\n]*)\]\(([^)\s]+)\)$/;

// The address's own line becomes `card`; null when the line is not in the
// note exactly once.
export function placeCard(body: string, written: string, url: string, card: string): { body: string; swap: Swap } | null {
  const lines = body.split("\n");
  const bare = (line: string) => {
    let s = (listLine(line).text || line).trim().replace(/^<(.+)>$/, "$1");
    const md = LINKED.exec(s);
    if (md) s = md[2];
    return asRead(s);
  };
  const want = [bare(written), url, url.replace(/^https:\/\//, "")];
  const at: number[] = [];
  let fenced = false;
  lines.forEach((line, i) => {
    if (FENCE.test(line)) { fenced = !fenced; return; }
    if (!fenced && want.includes(bare(line))) at.push(i);
  });
  if (at.length !== 1) return null;
  const before = lines[at[0]];
  lines[at[0]] = card;
  return { body: lines.join("\n"), swap: { before, after: card } };
}
