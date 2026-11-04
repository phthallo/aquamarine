// Markdown formatting commands as text edits, so the same commands back the
// keyboard shortcuts and the selection menu and can be tested without a DOM.
// Change positions are offsets into the original text; `selection` is in
// the edited text.

export interface Change { from: number; to: number; insert: string }
export interface Edit { changes: Change[]; selection: { from: number; to: number } }

export type Inline = "bold" | "italic" | "strike" | "code";
export type Block = "bullet" | "ordered" | "task" | "quote";

const MARKERS: Record<Inline, string> = { bold: "**", italic: "*", strike: "~~", code: "`" };

const HEADING = /^(#{1,6})[ \t]+/;
const LIST = /^([ \t]*)(?:[-*+][ \t]+\[[ xX]\][ \t]+|[-*+][ \t]+|\d+[.)][ \t]+)/;
const QUOTE = /^([ \t]*)>[ \t]?/;
const PREFIX: Record<Block, RegExp> = {
  bullet: /^[ \t]*[-*+][ \t]+(?!\[[ xX]\][ \t])/,
  ordered: /^[ \t]*\d+[.)][ \t]+/,
  task: /^[ \t]*[-*+][ \t]+\[[ xX]\][ \t]+/,
  quote: QUOTE
};

export function apply(text: string, edit: Edit) {
  let out = text;
  for (const c of [...edit.changes].sort((a, b) => b.from - a.from)) out = out.slice(0, c.from) + c.insert + out.slice(c.to);
  return out;
}

// Bold, italic, strikethrough or inline code around the selection, or off
// when every selected line already has it. Each line is wrapped on its own,
// since emphasis cannot cross a paragraph, and surrounding spaces stay
// outside the markers.
export function toggleInline(text: string, from: number, to: number, kind: Inline): Edit {
  const mark = MARKERS[kind];
  const m = mark.length;
  if (from === to) {
    if (around(text, from, to, kind)) return { changes: [{ from: from - m, to: to + m, insert: "" }], selection: { from: from - m, to: from - m } };
    return { changes: [{ from, to, insert: mark + mark }], selection: { from: from + m, to: from + m } };
  }
  const segments = selectedLines(text, from, to)
    .map((l) => trim(text, Math.max(l.from, from), Math.min(l.to, to)))
    .filter(([a, b]) => a < b);
  if (!segments.length) return { changes: [], selection: { from, to } };
  const changes: Change[] = [];
  if (segments.every(([a, b]) => around(text, a, b, kind))) {
    for (const [a, b] of segments) changes.push({ from: a - m, to: a, insert: "" }, { from: b, to: b + m, insert: "" });
  } else if (segments.every(([a, b]) => within(text, a, b, kind))) {
    for (const [a, b] of segments) changes.push({ from: a, to: a + m, insert: "" }, { from: b - m, to: b, insert: "" });
  } else {
    for (const [a, b] of segments) changes.push({ from: a, to: a, insert: mark }, { from: b, to: b, insert: mark });
  }
  const first = segments[0][0];
  const last = segments[segments.length - 1][1];
  return { changes, selection: { from: mapPos(changes, first, 1), to: mapPos(changes, last, -1) } };
}

// `#` to `######` on each selected line; level 0 or the same level again
// makes it a paragraph.
export function setHeading(text: string, from: number, to: number, level: number): Edit {
  const lines = selectedLines(text, from, to);
  const same = level > 0 && lines.every((l) => (text.slice(l.from, l.to).match(HEADING)?.[1].length ?? 0) === level);
  return prefixEdit(text, from, to, lines, (line) => ({
    remove: line.match(HEADING)?.[0].length ?? 0,
    insert: same || level === 0 ? "" : `${"#".repeat(level)} `
  }));
}

// A list or quote prefix on each selected line, replacing any other list
// marker; off when every non-blank line already has it.
export function toggleBlock(text: string, from: number, to: number, kind: Block): Edit {
  const lines = selectedLines(text, from, to);
  const filled = lines.filter((l) => text.slice(l.from, l.to).trim());
  const on = filled.length > 0 && filled.every((l) => PREFIX[kind].test(text.slice(l.from, l.to)));
  let n = 0;
  return prefixEdit(text, from, to, lines, (line) => {
    if (!line.trim() && lines.length > 1) return { remove: 0, insert: "" };
    if (kind === "quote") {
      const quoted = line.match(QUOTE);
      return on && quoted ? { remove: quoted[0].length, insert: quoted[1] } : { remove: 0, insert: "> " };
    }
    const list = line.match(LIST);
    const indent = list?.[1] ?? line.match(/^[ \t]*/)![0];
    const remove = list ? list[0].length : indent.length;
    if (on) return { remove, insert: indent };
    n += 1;
    return { remove, insert: indent + (kind === "bullet" ? "- " : kind === "task" ? "- [ ] " : `${n}. `) };
  });
}

// `[text](url)` around the selection with `url` selected; a selected url
// becomes the target and the cursor goes between the brackets.
export function insertLink(text: string, from: number, to: number): Edit {
  const selected = text.slice(from, to);
  if (/^(https?:\/\/|mailto:)\S+$/.test(selected)) {
    return { changes: [{ from, to, insert: `[](${selected})` }], selection: { from: from + 1, to: from + 1 } };
  }
  const label = selected.replace(/\s*\n\s*/g, " ");
  const url = from + label.length + 3;
  return { changes: [{ from, to, insert: `[${label}](url)` }], selection: label ? { from: url, to: url + 3 } : { from: from + 1, to: from + 1 } };
}

function prefixEdit(text: string, from: number, to: number, lines: { from: number; to: number }[], edit: (line: string) => { remove: number; insert: string }): Edit {
  const changes: Change[] = [];
  for (const l of lines) {
    const { remove, insert } = edit(text.slice(l.from, l.to));
    if (text.slice(l.from, l.from + remove) === insert) continue;
    changes.push({ from: l.from, to: l.from + remove, insert });
  }
  return { changes, selection: { from: mapPos(changes, from, 1), to: mapPos(changes, to, 1) } };
}

// Where `pos` lands after the changes. At an insertion point, assoc 1 puts
// it after the inserted text and -1 before.
function mapPos(changes: Change[], pos: number, assoc: 1 | -1) {
  let out = pos;
  for (const c of changes) {
    if (c.to < pos || (c.to === pos && c.from < pos)) out += c.insert.length - (c.to - c.from);
    else if (c.from < pos) out -= pos - c.from;
    else if (c.from === pos && assoc > 0) out += c.insert.length;
  }
  return out;
}

function selectedLines(text: string, from: number, to: number) {
  const lines: { from: number; to: number }[] = [];
  let start = text.lastIndexOf("\n", from - 1) + 1;
  // A selection ending at the start of a line does not include that line.
  const end = to > from && text[to - 1] === "\n" ? to - 1 : to;
  for (;;) {
    const stop = text.indexOf("\n", start) === -1 ? text.length : text.indexOf("\n", start);
    lines.push({ from: start, to: stop });
    if (stop >= end || stop === text.length) return lines;
    start = stop + 1;
  }
}

function trim(text: string, a: number, b: number): [number, number] {
  while (a < b && /\s/.test(text[a])) a++;
  while (b > a && /\s/.test(text[b - 1])) b--;
  return [a, b];
}

// Whether the markers sit just outside [a, b). Stars are counted as runs:
// an odd run is italic and a run of two or more holds bold, so `***x***`
// is both.
function around(text: string, a: number, b: number, kind: Inline) {
  const mark = MARKERS[kind];
  if (text.slice(a - mark.length, a) !== mark || text.slice(b, b + mark.length) !== mark) return false;
  if (kind === "italic") return stars(text, a, -1) % 2 === 1 && stars(text, b, 1) % 2 === 1;
  return true;
}

// Whether the selection itself starts and ends with the markers.
function within(text: string, a: number, b: number, kind: Inline) {
  const mark = MARKERS[kind];
  if (b - a <= mark.length * 2 || !text.startsWith(mark, a) || text.slice(b - mark.length, b) !== mark) return false;
  if (kind === "italic") return stars(text, a, 1) % 2 === 1 && stars(text, b, -1) % 2 === 1;
  return true;
}

function stars(text: string, at: number, dir: 1 | -1) {
  let n = 0;
  for (let i = dir === 1 ? at : at - 1; text[i] === "*"; i += dir) n++;
  return n;
}
