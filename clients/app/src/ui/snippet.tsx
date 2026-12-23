import { For } from "solid-js";

// Quote and list marks, then a heading's or a checkbox. A # with no space
// after it is a tag.
const MARKS = /^\s*[>*-]*(?:#+(?=\s|$)|\s*\[[ xX]\](?=\s|$))?/;
const LINK = /!?\[([^[\]]*)\]\((?:[^()]|\([^()]*\))*\)/g;

// Markdown as one line of its words, as views.rs `plain` makes it.
const plain = (body: string) =>
  body.replace(/^---\n[\s\S]*?\n---/, "").split("\n").map((line) => line.replace(MARKS, "")).join(" ")
    .split(/\s+/).filter(Boolean).join(" ").replace(/\[\[[^[\]|]*\|/g, "").replace(LINK, "$1").replace(/\*\*|__|`|\[\[|\]\]/g, "");

// One lowercase character for each character, as views.rs folds them: a whole
// string's toLowerCase() can be longer than the string.
const fold = (chars: string[]) => chars.map((c) => Array.from(c.toLowerCase())[0] ?? c);

// Where the query starts in `chars`, or -1.
function matchAt(chars: string[], query: string) {
  const text = fold(chars), words = fold([...query]);
  return text.findIndex((_, i) => words.every((c, j) => text[i + j] === c));
}

export const holds = (text: string, query: string) => matchAt([...text], query) >= 0;

// The text from the first whole word within `before` characters of the match.
// Chinese and Japanese characters and emoji are twice as wide, so each counts
// as two.
function around(text: string, query: string, before: number, after = Infinity) {
  const chars = [...text], at = matchAt(chars, query);
  if (at < 0) return "";
  let reach = at;
  for (let room = before; reach > 0 && (room -= chars[reach - 1]! >= "\u2E80" ? 2 : 1) >= 0;) reach--;
  const space = chars.indexOf(" ", reach);
  const start = reach === 0 || chars[reach - 1] === " " || space < 0 || space >= at ? reach : space + 1;
  const end = Math.min(chars.length, at + [...query].length + after);
  return `${start > 0 ? "…" : ""}${chars.slice(start, end).join("")}${end < chars.length ? "…" : ""}`;
}

// A record's line around the match: the server's, or from the text on this
// device (sealed notes are searched here).
export const snippetOf = (row: { snippet?: string | undefined; body?: string | null | undefined }, query: string) =>
  row.snippet || (row.body && query ? around(plain(row.body), query, 20, 80) : "");

// The line cut closer to the match, for a list down to 240px wide.
export const shortLead = (line: string, query: string) => around(line, query, 12);

// The line with each place the query occurs in bold.
export function Snippet(props: { text: string; query: string }) {
  const parts = () => {
    const out: string[] = [], size = [...props.query].length;
    let rest = [...props.text];
    for (let at; size && (at = matchAt(rest, props.query)) >= 0; rest = rest.slice(at + size)) out.push(rest.slice(0, at).join(""), rest.slice(at, at + size).join(""));
    return [...out, rest.join("")];
  };
  return <span class="snippet"><For each={parts()}>{(part, i) => (i() % 2 ? <b>{part}</b> : part)}</For></span>;
}
