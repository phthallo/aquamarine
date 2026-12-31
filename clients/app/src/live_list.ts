import { calloutHeader, calloutType } from "./callout";
import { marker, skipFence } from "./columns";

// A live list as a note keeps it: a callout with one bullet per line of its
// filter, the source first. Only its rows' filter is written, never a row.
//
//   > [!list] Due this week
//   > - Tasks
//   > - Not done
//
// aquamarine-core's markdown/live_list.rs reads the same text, more loosely,
// to leave it out of published pages.

// `words` is null for a line that isn't a bullet of plain words.
export interface ListLine { raw: string; words: string | null }
export interface ListText { heading: string; source: string; lines: ListLine[] }

const BULLET = /^[-*+][ \t]+(?=\S)/;
const SOURCE = /^(?:Tasks|Notes|\[.*\]\(#\/collections\/[\w-]+\/[\w-]+\))$/;

// Characters that would format the words, or, for a "#", "[[" or "%%", tag
// the note, link it or hide the rest. The server takes a "#" after a "\" as
// a tag, so those three are written as character references.
const PLAIN = /\\|[*`~<]|&(?=(?:amp|#35|#91|#37);)|#|\[\[|%%/g;
const NAMED: Record<string, string> = { "&": "&amp;", "#": "&#35;", "[[": "&#91;&#91;", "%%": "&#37;&#37;" };
const CODED: Record<string, string> = { amp: "&", "#35": "#", "#91": "[", "#37": "%" };
export const listWords = (text: string) => text.replace(/\s+/g, " ").trim().replace(PLAIN, (m) => NAMED[m] ?? `\\${m}`);
export const plainWords = (text: string) => text.replace(/\\([!-/:-@[-`{-~])|&(amp|#35|#91|#37);/g, (_, mark?: string, code?: string) => mark ?? CODED[code!]);

const headerOf = (line: string) => {
  const header = /^>/.test(line) ? calloutHeader(line.replace(/^> ?/, "").trimEnd()) : null;
  return header && calloutType(header.kind) === "list" ? header : null;
};

// The list that `block`, the lines of one quote, is; null for any other
// callout, such as a member's own of the type "list".
export function listText(block: string): ListText | null {
  const [first, ...rest] = block.split("\n");
  const header = headerOf(first);
  if (!header) return null;
  const lines = rest.map((line): ListLine => {
    const raw = line.trimEnd();
    const text = raw.replace(/^ {0,3}> ?/, "");
    const quoted = text !== raw;
    return { raw, words: !text.trim() ? "" : quoted && BULLET.test(text) ? text.replace(BULLET, "") : null };
  }).filter((line) => line.words !== "");
  const source = lines.shift()?.words;
  return source && SOURCE.test(source) ? { heading: plainWords(header.title.trim()), source, lines } : null;
}

// `block` with another heading. Its other lines stay as written.
export function withHeading(block: string, heading: string) {
  const [first, ...rest] = block.split("\n");
  const words = listWords(heading);
  return [`${/^> ?\[![^\]]*\][+-]?/.exec(first)![0]}${words && ` ${words}`}${first.endsWith("\r") ? "\r" : ""}`, ...rest].join("\n");
}

// `block` with other lines under its heading: bullets by their words, and
// lines that this version can't read as they are.
export function withLines(block: string, source: string, bullets: string[], unread: string[]) {
  const first = block.split("\n")[0];
  const end = first.endsWith("\r") ? "\r" : "";
  return [first, ...[...[source, ...bullets].map((words) => `> - ${words}`), ...unread].map((line) => line + end)].join("\n");
}

const STARTS_BLOCK = /^ {0,3}(?:#{1,6}(?:\s|$)|[-*+]\s|\d+[.)]\s|`{3}|~{3}|([-*_])[ \t]*(?:\1[ \t]*){2,}\s*$|<)/;

// `body` with each of its live lists as a callout that holds its heading only
// and whose type is LIST_MARK with its place, for a renderer. No note can
// hold that type.
export const LIST_MARK = `live-list-${Math.random().toString(36).slice(2)}`;
export function markedLists(body: string) {
  const lines = body.split("\n");
  listBlocks(lines).reverse().forEach(({ from, to, text }, i, all) => {
    lines.splice(from, to - from, `> [!${LIST_MARK}-${all.length - 1 - i}] ${text.split("\n")[0].replace(/^> ?\[![^\]]*\][+-]?/, "").trim()}`);
  });
  return lines.join("\n");
}

// The live lists that stand in these lines on the page or in a column, from
// the line `from` up to `to`, found without reading the Markdown.
export function listBlocks(lines: string[]): { from: number; to: number; text: string }[] {
  const found: { from: number; to: number; text: string }[] = [];
  for (let at = 0; at < lines.length; at++) {
    if (!/^ {0,3}>/.test(lines[at])) { at = skipFence(lines, at); continue; }
    let to = at + 1;
    // A line without its ">" goes on with the paragraph above it.
    while (to < lines.length && lines[to].trim() && (/^ {0,3}>/.test(lines[to]) || !(STARTS_BLOCK.test(lines[to]) || marker(lines[to])))) to++;
    const text = lines.slice(at, to).join("\n");
    if (listText(text)) found.push({ from: at, to, text });
    at = to - 1;
  }
  return found;
}
