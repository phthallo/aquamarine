// Links on the words of a journal entry. The AI names the words and the
// record; the entry reads as it was typed.
import type { Store } from "./store";
import type { AiBlock } from "./types";
import { hiddenRanges } from "./markdown";
import { fileName, noteLinkOver } from "./note_links";
import { noteTitle } from "./format";
import { isNote } from "./page_kind";
import { pageOf } from "./filing";
import { stampLength } from "./journal";
import { referencePill } from "./links";
import { parseReference, parseCoreRef, referenceOver } from "./references";

type NamedLink = NonNullable<Extract<AiBlock, { type: "journal" }>["links"]>[number];

export interface EntryLink {
  words: string;
  // The record's own name, for the tray.
  name: string;
  write: (words: string) => string;
}

// The links this device can write into the note `ownId`. One is left out
// when its record can't be read here, or when a link by its title would
// open another note.
export async function entryLinks(store: Store, links: NamedLink[], ownId: string): Promise<EntryLink[]> {
  const found = await Promise.all(links.map(async ({ words, record }): Promise<EntryLink | null> => {
    const core = parseCoreRef(record);
    if (core?.kind === "note") {
      const page = pageOf(store, core.id);
      const title = page?.title?.trim();
      if (!page || !title || !isNote(page) || page.archived_at || page.locked || store.serverId(page.id) === ownId) return null;
      if ([title, fileName(title)].some((name) => store.linkTarget(name)?.id !== page.id)) return null;
      return { words, name: noteTitle(page), write: (typed) => noteLinkOver(title, typed) };
    }
    const ref = parseReference(`aquamarine:${record}`);
    const pill = ref && await referencePill(store, ref.extensionId, ref.recordId, "").catch(() => null);
    return pill ? { words, name: pill.text, write: (typed) => referenceOver(typed, ref.extensionId, ref.recordId) } : null;
  }));
  return found.filter((l) => l != null);
}

// Text that no link may be put inside: links and embeds of either kind,
// addresses and #tags.
const TAKEN = /!?\[\[[^\]\n]*\]\]|!?\[(?:\\.|[^\]\\\n])*\]\((?:[^()\n]|\([^()\n]*\))*\)|<[^<>\s]+>|[a-z][a-z\d+.-]*:\/\/\S+|\bwww\.\S+|\S+@\S+\.\S+|(?<!\S)#[\p{L}\p{N}_/-]+/giu;

const QUOTES: Record<string, string> = { "'": "['‘’]", "‘": "['‘’]", "’": "['‘’]", '"': '["“”]', "“": '["“”]', "”": '["“”]' };

// `words` as whole words within one line, with any spacing and quote marks.
function wholeWords(words: string, flags: string) {
  const source = words.trim().split(/\s+/)
    .map((w) => w.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&").replace(/['‘’"“”]/g, (q) => QUOTES[q])).join("[^\\S\\n]+");
  // A bracket beside the link's own would change where the link starts or ends.
  return new RegExp(`(?<![\\p{L}\\p{N}\\p{M}_[])${source}(?![\\p{L}\\p{N}\\p{M}_\\]])`, flags);
}

// The entry with each link on the first place its words stand, longer words
// first where two overlap. Nothing else in the entry changes.
export function linkEntry(entry: string, links: EntryLink[]): { entry: string; names: string[] } {
  const start = stampLength(entry);
  const taken = [...hiddenRanges(entry), ...[...entry.matchAll(TAKEN)].map((m): [number, number] => [m.index, m.index + m[0].length])];
  const placed: { from: number; to: number; link: EntryLink }[] = [];
  for (const link of [...links].sort((a, b) => b.words.length - a.words.length)) {
    if (!link.words.trim()) continue;
    const at = ["gu", "giu"].flatMap((flags) => [...entry.matchAll(wholeWords(link.words, flags))])
      .map((m) => ({ from: m.index, to: m.index + m[0].length, link }))
      .find((p) => p.from >= start && !taken.some(([from, to]) => p.from < to && from < p.to));
    if (!at) continue;
    taken.push([at.from, at.to]);
    placed.push(at);
  }
  placed.sort((a, b) => a.from - b.from);
  let out = "";
  let end = 0;
  for (const { from, to, link } of placed) {
    out += entry.slice(end, from) + link.write(entry.slice(from, to));
    end = to;
  }
  return { entry: out + entry.slice(end), names: [...new Set(placed.map((p) => p.link.name))] };
}

const WIKI = /(?<!!)\[\[([^\]|#\n]+)(?:#[^\]|\n]*)?(?:\|([^\]\n]*))?\]\]/g;
const RECORD_OR_NOTE = /(?<!!)\[((?:\\.|[^\]\\\n])+)\]\((?:aquamarine:[\w/-]+|(?![a-z][a-z\d+.-]*:)[^()\s]+\.md)\)/gi;
const WEB_LINE = /^[^\S\n]*\[((?:\\.|[^\]\\\n])+)\]\(https?:[^()\s]*\)[^\S\n]*$/gim;

// A line that a link sent from a capture box makes (saved_address.ts). Its
// words are the page's, not the person's.
export const LINK_LINE = /^\s*\[(?:\\.|[^\]\\])*\]\((?:https?:|aquamarine:(?:saved|recipes|entities)\/)[^()\s]*\)\s*$/;

// Text with each link to a note or a record as its words alone, and so a web
// page's on a line of its own. One among other words keeps its address.
export function linkWords(text: string) {
  const words = (_: string, label: string) => label.replace(/\\([!-/:-@[-`{-~])/g, "$1");
  return text.replace(WIKI, (_, title: string, alias?: string) => (alias?.trim() ? alias : title))
    .replace(RECORD_OR_NOTE, words).replace(WEB_LINE, words);
}

// Code, a mark that is escaped, and the entities that keep a page's words from
// adding tags, highlights and comments (web_read/markdown.rs `escaped`).
const WRITTEN = /(`+)(?!`)[^]*?[^`]\1(?!`)|\\([!-/:-@[-`{-~])|&(?:#(35|37|61)|amp);/g;
const PICTURE = /!\[([^\]\n]*)\]\((https?:[^()\s]*)\)/;
const HELD = 0xe000;

// Text as Today shows it: its words without Markdown's escapes, and between
// them the alt text and the address of each picture from the web.
export function shownWords(text: string): string[] {
  const held = linkWords(text.replace(WRITTEN, (all: string, _: string, mark?: string, code?: string) =>
    (mark ?? (code ? String.fromCharCode(+code) : all === "&amp;" ? "&" : all)).replace(/[!-~]/g, (c) => String.fromCharCode(HELD + c.charCodeAt(0)))));
  return held.split(PICTURE).map((part) => part.replace(/[\ue021-\ue07e]/g, (c) => String.fromCharCode(c.charCodeAt(0) - HELD)));
}
