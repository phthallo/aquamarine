// Column layouts in Markdown, written with the markers of the Obsidian
// plugin Advanced Multi Column:
//
//   %% col-start %%
//   %% col-break:40 %%
//   left
//   %% col-break:60 %%
//   right
//   %% col-end %%
//
// The markers are Obsidian comments, so without the plugin the note reads as
// its columns one after the other. A marker is alone on its line and starts
// at the first character. The number after `col-break:` (or `w:`) is the
// column's width in percent; other style tokens are kept as written. Lines
// between `col-start` and the first `col-break` are not shown.

const MARKER = /^%%[ \t]*col-(start|break|end)[ \t]*(?::([^%]*?))?[ \t]*%%[ \t]*$/i;
export const FENCE = /^ {0,3}(`{3,}|~{3,})/;

export const START = "%% col-start %%";
export const BREAK = "%% col-break %%";
export const END = "%% col-end %%";

export interface Marker { kind: "start" | "break" | "end"; tokens: string }

export function marker(line: string): Marker | null {
  const m = line.match(MARKER);
  return m ? { kind: m[1].toLowerCase() as Marker["kind"], tokens: (m[2] ?? "").trim() } : null;
}

function isWidth(token: string) {
  return /^(w:)?\d+(\.\d+)?$/i.test(token.trim());
}

// The width a `col-break` line asks for, in percent, or null.
export function markerWidth(line: string): number | null {
  const token = marker(line)?.tokens.split(",").find(isWidth);
  if (!token) return null;
  const width = Number(token.trim().replace(/^w:/i, ""));
  return width > 0 && width <= 100 ? width : null;
}

// The `col-break` line with its width set or, for null, removed. Its other
// tokens stay.
export function withWidth(line: string, width: number | null) {
  const rest = (marker(line)?.tokens ?? "").split(",").map((t) => t.trim()).filter((t) => t && !isWidth(t));
  const tokens = [...(width == null ? [] : [String(width)]), ...rest];
  return tokens.length ? `%% col-break:${tokens.join(",")} %%` : BREAK;
}

// The share of the row each column takes, in percent. Columns without a
// width split what the others leave, or take the others' average when
// nothing is left.
export function shares(widths: (number | null)[]): number[] {
  const set = widths.filter((w): w is number => w != null);
  if (!set.length) return widths.map(() => 100 / widths.length);
  const used = set.reduce((a, b) => a + b, 0);
  const open = widths.length - set.length;
  const each = open && used < 100 ? (100 - used) / open : used / set.length;
  const raw = widths.map((w) => w ?? each);
  const total = raw.reduce((a, b) => a + b, 0);
  return raw.map((w) => (w / total) * 100);
}

// A share as a whole percent from 1 to 99, in the two digits the
// stylesheets read.
export function widthDigits(share: number) {
  return String(Math.min(99, Math.max(1, Math.round(share)))).padStart(2, "0");
}

export interface Region {
  // Line numbers of the `col-start`, each `col-break` of this layout (not
  // of a layout nested in it) and the `col-end`.
  start: number;
  breaks: number[];
  end: number;
}

// The outermost column layouts in these lines. A layout counts when it is
// closed and has a column; markers in fenced code are text.
export function regions(lines: string[]): Region[] {
  const found: Region[] = [];
  let at = 0;
  while (at < lines.length) {
    const region = regionFrom(lines, at);
    if (region) {
      if (region.breaks.length) found.push(region);
      at = region.end + 1;
    } else {
      at = skipFence(lines, at) + 1;
    }
  }
  return found;
}

// A private-use character that brackets the lines `markColumns` writes. It
// is replaced in a note's text before rendering, so a note cannot write one.
export const MARK = String.fromCharCode(0xe000);

// For a renderer: the lines with each layout's marker lines replaced by
// paragraphs that `columnsHtml` turns into the layout's elements once the
// Markdown is HTML. `marks` counts those paragraphs. Lines between
// `col-start` and the first `col-break` are dropped.
export function markColumns(lines: string[]): { lines: string[]; marks: number } {
  const out: string[] = [];
  let marks = 0;
  let at = 0;
  const mark = (text: string) => { out.push("", `${MARK}${text}${MARK}`, ""); marks++; };
  for (const region of regions(lines)) {
    out.push(...lines.slice(at, region.start));
    mark("columns");
    const share = shares(region.breaks.map((line) => markerWidth(lines[line])));
    region.breaks.forEach((line, k) => {
      mark(`${k ? "next" : "first"} ${widthDigits(share[k])}`);
      const inner = markColumns(lines.slice(line + 1, region.breaks[k + 1] ?? region.end));
      out.push(...inner.lines);
      marks += inner.marks;
    });
    mark("end");
    at = region.end + 1;
  }
  out.push(...lines.slice(at));
  return { lines: out, marks };
}

// The HTML with the paragraphs of `markColumns` as elements, or null when
// not all `marks` of them came through as paragraphs (one ended up inside
// a code or HTML block), in which case the note is rendered without layouts.
export function columnsHtml(html: string, marks: number): string | null {
  let found = 0;
  const out = html.replace(new RegExp(`<p>${MARK}(columns|end|(first|next) (\\d+))${MARK}</p>\\n?`, "g"), (_, what: string, place: string | undefined, width: string | undefined) => {
    found++;
    if (what === "columns") return "<div class=\"note-columns\">\n";
    if (what === "end") return "</div>\n</div>\n";
    return `${place === "next" ? "</div>\n" : ""}<div class="note-column" data-width="${width}">\n`;
  });
  return found === marks ? out : null;
}

// The lines without the marker lines outside fenced code.
export function withoutMarkers(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    const fenced = skipFence(lines, i);
    if (fenced !== i) {
      out.push(...lines.slice(i, fenced + 1));
      i = fenced;
    } else if (!marker(lines[i])) {
      out.push(lines[i]);
    }
  }
  return out;
}

// The last line of the fenced code block that opens at `at`, or `at`.
export function skipFence(lines: string[], at: number) {
  const open = lines[at].match(FENCE);
  if (!open) return at;
  for (let i = at + 1; i < lines.length; i++) {
    const close = lines[i].match(FENCE);
    if (close && close[1][0] === open[1][0] && close[1].length >= open[1].length && !lines[i].slice(close[0].length).trim()) return i;
  }
  return lines.length - 1;
}

function regionFrom(lines: string[], start: number): Region | null {
  if (marker(lines[start])?.kind !== "start") return null;
  const breaks: number[] = [];
  let depth = 1;
  for (let i = start + 1; i < lines.length; i++) {
    const fenced = skipFence(lines, i);
    if (fenced !== i) { i = fenced; continue; }
    const kind = marker(lines[i])?.kind;
    if (kind === "start") depth++;
    else if (kind === "break" && depth === 1) breaks.push(i);
    else if (kind === "end" && --depth === 0) return { start, breaks, end: i };
  }
  return null;
}
