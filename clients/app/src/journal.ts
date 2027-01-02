// Entries the capture chat writes into the Journal section of the daily
// note. They are written on this device, so they work with encrypted notes
// and offline.

import { dayOf, wallClock } from "./zone";

const SECTION = /^##\s+journal\s*$/i;
const HEADING = /^#{1,2}\s/;

const pad = (n: number) => String(n).padStart(2, "0");

// The user's words as written, after the time they were sent on the clock
// of `tz`, the workspace's zone that picks the daily note (unset: this
// device's). Tasks link to an entry by its stamp, so one in a minute `body`
// already has gets the seconds too, moved on until the stamp is free.
// `author`: the writer's name, given in a workspace with other members.
// `day`: the note's day. An entry written on another day has that date after
// its time, where versions that don't know the date read a name.
export function journalEntry(at: Date, text: string, body = "", tz?: string, author?: string | null, day?: string): string {
  const clock = wallClock(at, tz);
  const minute = `${pad(clock.hour)}:${pad(clock.minute)}`;
  const used = new Set(journalEntries(body).map((e) => e.anchor));
  let time = minute;
  for (let s = at.getSeconds(); used.has(time) && s < 60; s++) time = `${minute}:${pad(s)}`;
  const name = author?.replace(/[*\n]/g, "").trim();
  const written = dayOf(at, tz);
  return `**${time}${day && written !== day ? ` · ${written}` : ""}${name ? ` · ${name}` : ""}** ${entryText(text)}`;
}

const STAMP = /^\*\*(\d{2}:\d{2}(?::\d{2})?)(?: · (\d{4}-\d{2}-\d{2}))?(?: · [^*\n]+)?\*\*\s/;

// `text` as an entry holds it. A line after the first that would read as a
// heading or another entry's stamp gets a space in front, which Markdown
// renders the same outside a code block.
export function entryText(text: string): string {
  return text.trim().split(/\r\n?|\n/)
    .map((line, i) => (i > 0 && (HEADING.test(line) || STAMP.test(line)) ? ` ${line}` : line)).join("\n");
}

// The writer's name for a journal entry: the person's own, in a workspace
// with other members; none in a workspace of one.
export function journalAuthor(me: { user: { name: string }; account: { others?: unknown[] } } | null | undefined) {
  return me?.account.others?.length ? me.user.name : null;
}

// The HH:MM or HH:MM:SS stamp an entry starts with, which tasks made from
// it keep.
export function entryAnchor(entry: string): string | null {
  return entry.match(STAMP)?.[1] ?? null;
}

// The date in the stamp of an entry written on another day than its note's.
const entryWritten = (entry: string) => entry.match(STAMP)?.[2];

export function stampLength(entry: string) {
  return entry.match(STAMP)?.[0].length ?? 0;
}

// The entries in the Journal section: each one's stamp and words, up to a
// blank line. What the AI added under an entry is left out. `written`: the
// day it was written, when that isn't the note's. `line`: the line of `body`
// that `text` starts on.
export function journalEntries(body: string): { anchor: string; written?: string | undefined; line: number; text: string }[] {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => SECTION.test(line));
  if (start < 0) return [];
  const out: { anchor: string; written: string | undefined; line: number; lines: string[] }[] = [];
  let current: (typeof out)[number] | null = null;
  for (const [i, line] of lines.entries()) {
    if (i <= start) continue;
    if (HEADING.test(line)) break;
    const anchor = entryAnchor(line);
    if (anchor) {
      out.push(current = { anchor, written: entryWritten(line), line: i, lines: [line.replace(STAMP, "")] });
    } else if (!line.trim() || line.startsWith(">")) {
      current = null;
    } else {
      current?.lines.push(line);
    }
  }
  return out.map((e) => ({ anchor: e.anchor, written: e.written, line: e.line + e.lines.findIndex((line) => line.trim()), text: e.lines.join("\n").trim() })).filter((e) => e.text);
}

// Whether an entry can end at `end` of `text`: a blank line, a quote, a heading
// or another entry comes next.
function endsAt(text: string, end: number) {
  const next = text.slice(end + 1).split("\n", 1)[0];
  return (end === text.length && !text.endsWith("\n")) || (text[end] === "\n" && (!next.trim() || next.startsWith(">") || HEADING.test(next) || !!entryAnchor(next)));
}

// The entry stamped `anchor`, with its stamp: `length` characters of words, or
// its first paragraph when it was edited since it had that many. Two devices
// can write the same stamp: then only the one entry with that many characters,
// or with one of `words` where they are known, and null when none or several are.
export function entryAt(body: string, anchor: string, length: number, words?: string[]): string | null {
  const found: string[] = [];
  let at = 0;
  let inJournal = false;
  for (const line of body.split("\n")) {
    if (HEADING.test(line)) inJournal = SECTION.test(line);
    else if (inJournal && entryAnchor(line) === anchor) found.push(body.slice(at));
    at += line.length + 1;
  }
  if (found.length > 1) {
    const same = found.flatMap((rest) => {
      const stamp = stampLength(rest);
      const end = stamp + (words ? words.find((w) => rest.startsWith(w, stamp) && endsAt(rest, stamp + w.length))?.length ?? NaN : length);
      return endsAt(rest, end) ? [rest.slice(0, end)] : [];
    });
    return same.length === 1 ? same[0] : null;
  }
  const [rest] = found;
  if (rest == null) return null;
  let end = stampLength(rest) + length;
  if (rest.length !== end && rest[end] !== "\n") for (end = 0; !endsAt(rest, end);) end = (rest.indexOf("\n", end + 1) + 1 || rest.length + 1) - 1;
  return rest.slice(0, end);
}

// Whether several entries have the stamp, so that it doesn't say which is meant.
export const stampShared = (body: string, anchor: string | null) => journalEntries(body).filter((e) => e.anchor === anchor).length > 1;

// Written lines outside the Journal section, such as a list a workflow
// added; headings and blank lines don't count.
export function linesOutsideJournal(body: string): number {
  let inJournal = false;
  let count = 0;
  for (const line of body.split("\n")) {
    if (SECTION.test(line)) inJournal = true;
    else if (HEADING.test(line)) inJournal = false;
    else if (!inJournal && line.trim() && !/^#{3,}\s/.test(line)) count++;
  }
  return count;
}

// The body with the entry at the end of its Journal section, which is added
// at the end of the note when it has none. `day`: the note's date, to put the
// entry before the first one written later instead. A stamp without a date is
// a time on that day.
export function withJournalEntry(body: string, entry: string, day?: string): string {
  const lines = body.split("\n");
  const start = lines.findIndex((line) => SECTION.test(line));
  if (start < 0) {
    const kept = body.trimEnd();
    return `${kept ? `${kept}\n\n` : ""}## Journal\n\n${entry}\n`;
  }
  let end = lines.findIndex((line, i) => i > start && HEADING.test(line));
  if (end < 0) end = lines.length;
  const writtenAt = (line: string) => { const time = entryAnchor(line); return time ? `${entryWritten(line) ?? day} ${time}` : ""; };
  const at = writtenAt(entry);
  const later = day && at ? lines.findIndex((line, i) => i > start && i < end && writtenAt(line) > at) : -1;
  if (later >= 0) return [...lines.slice(0, later), ...(lines[later - 1].trim() ? [""] : []), entry, "", ...lines.slice(later)].join("\n");
  let last = end;
  while (last > start + 1 && !lines[last - 1].trim()) last--;
  const after = lines.slice(end);
  return [...lines.slice(0, last), "", entry, ...(after.length ? ["", ...after] : [""])].join("\n");
}

// The body with `next` in place of `entry`, or null when the entry is no
// longer there as written.
export function withEntryReplaced(body: string, entry: string, next: string): string | null {
  const at = blockAt(body, entry);
  return at < 0 ? null : body.slice(0, at) + next + body.slice(at + entry.length);
}

// The body without `entry` and the blank line before it, or null when it is
// no longer there as written.
export function withoutJournalEntry(body: string, entry: string): string | null {
  const at = blockAt(body, entry);
  if (at < 0) return null;
  let from = at;
  while (from > 0 && body[from - 1] === "\n") from--;
  const rest = body.slice(at + entry.length);
  return from === 0 ? rest.replace(/^\n+/, "") : body.slice(0, from) + (rest.startsWith("\n") ? rest : `\n${rest}`);
}

// The Journal section's entries as written, each with what stands under it up
// to the next entry or heading.
function journalBlocks(body: string): string[] {
  const out: string[][] = [];
  let inJournal = false;
  for (const line of body.split("\n")) {
    if (HEADING.test(line)) inJournal = SECTION.test(line);
    else if (inJournal && entryAnchor(line)) out.push([line]);
    else if (inJournal) out.at(-1)?.push(line);
  }
  return out.map((lines) => lines.join("\n").trimEnd());
}

// `mine` with the entries `theirs` has and `base` hasn't, each at its time in
// the note of `day`, or null when `theirs` differs from `base` in anything
// else. Without it, two devices that each start a day's Journal section would
// make two of them.
export function withEntriesOf(base: string, mine: string, theirs: string, day: string): string | null {
  const had = new Set(journalBlocks(base));
  const added = journalBlocks(theirs).filter((block) => !had.has(block));
  if (!added.length) return null;
  let rest: string | null = theirs;
  for (const block of added) rest = rest && withoutJournalEntry(rest, block);
  const plain = (body: string) => body.replace(/\n\s*\n/g, "\n").trim().replace(/(^|\n)##\s+journal$/i, "").trim();
  if (rest == null || plain(rest) !== plain(base)) return null;
  return added.reduce((body, block) => (blockAt(body, block) >= 0 ? body : withJournalEntry(body, block, day)), mine);
}

// The body without the link to a file: with its line when the link is alone
// there, and with its journal entry when that held only the link. A blank
// line left inside an entry would end it there (journalEntries).
export function withoutFile(body: string, link: string): string {
  const at = body.indexOf(link);
  if (at < 0) return body;
  const from = at ? body.lastIndexOf("\n", at - 1) + 1 : 0;
  const end = body.indexOf("\n", at);
  const to = end < 0 ? body.length : end;
  const before = body.slice(from, at);
  const stamp = stampLength(before);
  if (before.slice(stamp).trim() || body.slice(at + link.length, to).trim()) return body.slice(0, at) + body.slice(at + link.length);
  if (!stamp) return end < 0 ? body.slice(0, Math.max(0, from - 1)) : body.slice(0, from) + body.slice(end + 1);
  const next = end < 0 ? "" : body.slice(end + 1).split("\n", 1)[0];
  const goesOn = next.trim() && !entryAnchor(next) && !next.startsWith(">") && !HEADING.test(next);
  return goesOn ? body.slice(0, at) + body.slice(end + 1) : withoutJournalEntry(body, body.slice(from, to)) ?? body;
}

// Where `entry` sits as whole lines in `body`; the newest copy, since a
// later message can repeat an earlier one.
function blockAt(body: string, entry: string): number {
  for (let at = body.lastIndexOf(entry); at >= 0; at = at ? body.lastIndexOf(entry, at - 1) : -1) {
    const end = at + entry.length;
    if ((at === 0 || body[at - 1] === "\n") && (end === body.length || body[end] === "\n")) return at;
  }
  return -1;
}
