// `with_section` in the server's routes/ai/workspace.rs, which a device runs
// for a section edit to an end-to-end encrypted note: the server checked the
// heading against the note the device sent, and the device applies the edit
// to the note as it is now. Keep the two in step.

const OUTLINE_TITLE_CHARS = 80;

// Rust's `str::lines`: no last empty line, and no "\r" at line ends.
function lines(body: string) {
  const all = body.split("\n").map((l) => l.replace(/\r$/, ""));
  if (all.length && all[all.length - 1] === "") all.pop();
  return all;
}

function unindented(line: string) {
  const spaces = line.length - line.replace(/^ +/, "").length;
  return spaces <= 3 && line[spaces] !== "\t" ? line.slice(spaces) : null;
}

function heading(line: string): [number, string] | null {
  const text = unindented(line);
  if (text == null) return null;
  const level = text.match(/^#*/)![0].length;
  const rest = text.slice(level);
  if (level < 1 || level > 6 || !(rest === "" || rest.startsWith(" ") || rest.startsWith("\t"))) return null;
  return [level, rest.trim().replace(/#+$/, "").trimEnd()];
}

function fenceOpen(line: string): [string, number] | null {
  const text = unindented(line);
  const mark = text?.[0];
  if (!text || (mark !== "`" && mark !== "~")) return null;
  const length = text.match(mark === "`" ? /^`*/ : /^~*/)![0].length;
  const info = text.slice(length);
  return length >= 3 && !(mark === "`" && info.includes("`")) ? [mark, length] : null;
}

function fenceCloses(line: string, mark: string, length: number) {
  const text = unindented(line);
  if (text == null) return false;
  const run = text.match(mark === "`" ? /^`*/ : /^~*/)![0].length;
  return run >= length && text.slice(run).trim() === "";
}

function frontmatter(all: string[]) {
  if (all[0]?.trimEnd() !== "---") return 0;
  const at = all.slice(1).findIndex((l) => l.trimEnd() === "---" || l.trimEnd() === "...");
  return at < 0 ? 0 : at + 2;
}

function headings(all: string[]) {
  const found: [number, number, string][] = [];
  let i = frontmatter(all);
  while (i < all.length) {
    const fence = fenceOpen(all[i]);
    if (fence) {
      const close = all.slice(i + 1).findIndex((l) => fenceCloses(l, fence[0], fence[1]));
      if (close >= 0) {
        i += close + 2;
        continue;
      }
    } else {
      const h = heading(all[i]);
      if (h) found.push([i, h[0], h[1]]);
    }
    i++;
  }
  return found;
}

function sectionLines(all: string[], name: string): [number, number] | null {
  const wanted = name.trim().replace(/^#+/, "").trim();
  const list = headings(all);
  let at = list.findIndex(([, , title]) => title.toLowerCase() === wanted.toLowerCase());
  if (at < 0) {
    const start = wanted.endsWith("…") ? wanted.slice(0, -1) : null;
    if (start == null || Array.from(start).length !== OUTLINE_TITLE_CHARS) return null;
    const matches = list.flatMap(([, , title], i) => (title.toLowerCase().startsWith(start.toLowerCase()) ? [i] : []));
    if (matches.length !== 1) return null;
    at = matches[0];
  }
  const [start, level] = list[at];
  const next = list.slice(at + 1).find(([, l]) => l <= level);
  return [start, next ? next[0] : all.length];
}

// `body` with the text under the first heading named `name` replaced by
// `text`; null when no one heading has that name.
export function withSection(body: string, name: string, text: string) {
  const all = lines(body);
  const bounds = sectionLines(all, name);
  if (!bounds) return null;
  const [start, end] = bounds;
  const out = all.slice(0, start + 1);
  const added = text.replace(/^\n+|\n+$/g, "");
  if (added) out.push(...lines(added));
  if (end < all.length) out.push("", ...all.slice(end));
  return out.join("\n") + "\n";
}
