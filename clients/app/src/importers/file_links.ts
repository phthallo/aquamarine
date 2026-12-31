// The Markdown links of an import's notes to files that are in it: a picture
// `![fox](pictures/fox.png)` and an attached file `[brief](brief.pdf)`. The
// app reads files by name, so each becomes `![[fox.png]]` or
// `[[brief.pdf|brief]]` as the note is written, once the name is known that
// the file has in the workspace.
import { hiddenRanges, namesImage, splitFrontmatter } from "../markdown";
import { baseName, extensionOf } from "./source";
import type { FileLink, MissingPicture, PlannedNote, SourceFile } from "./types";

// `[label](address "title")`. The label may hold one level of brackets, the
// address one of parentheses. Both are capped, so an unclosed one is not read
// to the end each time.
const LINK = /(!?)\[((?:[^[\]\\\n]|\\.|\[[^[\]\n]{0,500}\]){0,1000})\]\([ \t]*(?:<([^<>\n]{0,4096})>|((?:[^\s()\\<]|\\.|\([^\s()]{0,4096}\))(?:[^\s()\\]|\\.|\([^\s()]{0,4096}\)){0,4096}))(?:[ \t]+(?:"(?:[^"\\\n]|\\.){0,4096}"|'(?:[^'\\\n]|\\.){0,4096}'|\((?:[^()\\\n]|\\.){0,4096}\)))?[ \t]*\)/y;
const WIKILINK = /(!?)\[\[([^\]|#]+)[^\]]*\]\]/y;
const dirOf = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
const unescape = (text: string) => text.replace(/\\([!-/:-@[-`{-~])/g, "$1");

// `path` without "." and "..". One that leaves the folder it is read from
// keeps its leading "..".
function normal(path: string) {
  const out: string[] = [];
  for (const part of path.split("/")) {
    if (part === ".." && out.length && out.at(-1) !== "..") out.pop();
    else if (part !== "." && part !== "") out.push(part);
  }
  return out.join("/");
}

// The path as it reads, percent codes decoded, then as written for a file
// whose own name has a "%".
function written(href: string) {
  const raw = unescape(href).normalize("NFC");
  try { return [...new Set([decodeURIComponent(raw).normalize("NFC"), raw])]; } catch { return [raw]; }
}

// The folder that holds everything, as a zipped vault has one.
function topFolder(files: string[]) {
  const [first = ""] = files;
  const top = first.slice(0, first.indexOf("/") + 1);
  return top && files.every((f) => f.startsWith(top)) ? top : "";
}

interface Found { from: number; to: number; embed: boolean; label: string; href: string }

function linksIn(body: string) {
  const links: Found[] = [];
  const embeds: string[] = [];
  if (!/\]\(|!\[\[/.test(body)) return { links, embeds };
  const hidden = hiddenRanges(body);
  let h = 0;
  for (let at = splitFrontmatter(body)[0].length; at < body.length;) {
    while (h < hidden.length && hidden[h]![1] <= at) h++;
    if (h < hidden.length && hidden[h]![0] <= at) { at = hidden[h]![1]; continue; }
    if (body[at] === "\\") { at += 2; continue; }
    if (body[at] !== "[" && !(body[at] === "!" && body[at + 1] === "[")) { at++; continue; }
    WIKILINK.lastIndex = LINK.lastIndex = at;
    const wiki = WIKILINK.exec(body);
    if (wiki) {
      if (wiki[1]) embeds.push(wiki[2]!.trim());
      at += wiki[0].length;
      continue;
    }
    const m = LINK.exec(body);
    // A link around a picture stays, and the picture in it is read.
    const around = m && !m[1] && m[2]!.includes("![");
    const to = m ? at + m[0].length : at;
    if (!m || around || hidden.some(([from, end]) => from < to && end > at)) { at++; continue; }
    links.push({ from: at, to, embed: !!m[1], label: unescape(m[2]!), href: m[3] ?? m[4]! });
    at = to;
  }
  return { links, embeds };
}

// In a table the bar before a label is escaped.
function inTable(body: string, from: number, to: number) {
  const start = body.lastIndexOf("\n", from - 1) + 1;
  const end = body.indexOf("\n", to);
  return /(^|[^\\])\|/.test(`${body.slice(start, from)}\n${body.slice(to, end < 0 ? undefined : end)}`);
}

function rewritten(body: string, link: Found, path: string): FileLink {
  const { from, to, embed } = link;
  // A picture's label of digits alone would read as its width.
  const label = link.label.trim();
  const drop = !label || /[\]\n]/.test(label) || label === baseName(path) || (embed && /^\d+(x\d+)?$/.test(label));
  const bar = inTable(body, from, to) ? "\\|" : "|";
  return { from, to, path, before: embed ? "![[" : "[[", after: `${drop ? "" : bar + (bar === "|" ? label : label.replace(/\|/g, "\\|"))}]]` };
}

// Finds the files that the notes link and puts them on the notes, with the
// pictures they name that the import doesn't have. `loose`: what was chosen as
// single files, whose folders nobody knows: a picture chosen beside a note is
// found by its name. `refused`: files that are listed as skipped already.
export function linkFiles(notes: PlannedNote[], files: SourceFile[], loose: ReadonlySet<string>, refused: string[]) {
  const paths = new Set(files.map((f) => f.path));
  const lower = new Map<string, string>();
  const named = new Map<string, string[]>();
  for (const { path } of files) {
    const low = path.toLowerCase();
    if (!lower.has(low)) lower.set(low, path);
    named.set(baseName(low), [...(named.get(baseName(low)) ?? []), low]);
  }
  const find = (path: string) => (paths.has(path) ? path : lower.get(path.toLowerCase()));
  const top = topFolder([...paths, ...notes.map((n) => n.path)]);
  const resolve = (note: string, href: string) => {
    const dir = dirOf(note);
    for (const base of href.startsWith("/") ? [top, ""] : [dir, top, ""]) {
      for (const form of written(href)) {
        const found = find(normal(base + form));
        if (found) return found;
      }
    }
    return undefined;
  };
  const skipped = refused.map((path) => path.normalize("NFC").toLowerCase());

  const read = notes.map((note) => {
    const { links, embeds } = linksIn(note.body);
    const local = links.filter((l) => !/^(?:[a-z][a-z0-9+.-]*:|#|\/\/)/i.test(l.href));
    return { note, embeds, links: local.map((link) => ({ ...link, path: resolve(note.path, link.href) })) };
  });
  // The folders each file name is written with in the notes chosen as single
  // files. Two of them are two files, and one chosen file can't be both.
  const folders = new Map<string, Set<string>>();
  for (const { note, links } of read) {
    if (!loose.has(note.path)) continue;
    for (const { href } of links) {
      const path = normal(written(href)[0]!).toLowerCase();
      folders.set(baseName(path), (folders.get(baseName(path)) ?? new Set()).add(path));
    }
  }
  const beside = (href: string) => {
    const path = normal(written(href)[0]!).toLowerCase();
    return folders.get(baseName(path))?.size === 1 && loose.has(lower.get(baseName(path)) ?? "") ? lower.get(baseName(path)) : undefined;
  };
  for (const { note, links, embeds } of read) {
    const found: FileLink[] = [];
    const missing: MissingPicture[] = [];
    for (const link of links) {
      const path = link.path ?? (loose.has(note.path) ? beside(link.href) : undefined);
      const [name = ""] = written(link.href);
      if (path) {
        if (extensionOf(path) !== "canvas") found.push(rewritten(note.body, link, path));
      } else if (link.embed && namesImage(name)) missing.push({ path: normal((name.startsWith("/") ? top : dirOf(note.path)) + name) });
    }
    for (const name of embeds) {
      const low = name.toLowerCase();
      if (namesImage(name) && !named.get(baseName(low))?.some((p) => p === low || p.endsWith(`/${low}`))) missing.push({ path: name, byName: true });
    }
    if (found.length) note.links = found;
    const left = missing.filter(({ path }) => !skipped.some((s) => `/${s}`.endsWith(`/${path.toLowerCase()}`)));
    if (left.length) note.missing = left;
  }
}
