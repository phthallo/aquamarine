// References from a note to an extension's record, written as
// `[@Anna](aquamarine:people/<record id>)`: the label starts with the prefix
// the extension claims in its manifest, the address names the extension
// and the record.

// Characters an extension may claim; none of them starts other Markdown.
export const PREFIXES = "@%&^~$!";

export interface Reference { extensionId: string; recordId: string }

const HREF = /^aquamarine:([a-z0-9][a-z0-9-]{1,63})\/([\w-]{1,64})$/;

export function parseReference(href: string): Reference | null {
  const m = href.match(HREF);
  return m ? { extensionId: m[1], recordId: m[2] } : null;
}

// The app's own records use the extension id "aquamarine" (see links.ts).
export type CoreKind = "note" | "task" | "event" | "project" | "routine";
const CORE_REF = /^aquamarine\/(note|task|event|project|routine)-([\w-]{1,57})$/;

export function parseCoreRef(ref: string): { kind: CoreKind; id: string } | null {
  const m = CORE_REF.exec(ref);
  return m ? { kind: m[1] as CoreKind, id: m[2] } : null;
}

// The record an `aquamarine:` href names; `core` is set when it is the
// app's own note, task, event, project or routine.
export interface AnyRef extends Reference { core: { kind: CoreKind; id: string } | null }

export function parseAnyRef(href: string): AnyRef | null {
  const ref = parseReference(href);
  return ref && { ...ref, core: parseCoreRef(`${ref.extensionId}/${ref.recordId}`) };
}

// "<extension>/<record id>" for each record a note refers to, as the
// server keeps them (app/models/page.rb RECORD_REF).
export function referencesIn(markdown: string) {
  return [...new Set([...markdown.matchAll(/\]\(aquamarine:([a-z0-9][a-z0-9-]{1,63}\/[\w-]{1,64})\)/g)].map((m) => m[1]))];
}

export function referenceHref(extensionId: string, recordId: string) {
  return `aquamarine:${extensionId}/${recordId}`;
}

export function referenceLabel(prefix: string, title: string) {
  return `${prefix}${title.replace(/[\n\r]+/g, " ").trim()}`;
}

// What Markdown would read as formatting in plain words. A "_" between
// letters, as in snake_case, is none. A "\" must stand between two "=":
// highlights are found by "==" alone. `escaped_label` in the server's
// executor.rs has the same rules.
const FORMATTING = /[[\]\\*`~<]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])|(?<==)=|&(?=#?[A-Za-z0-9]+;)/gu;

// A link to a record, over plain words.
export function referenceMarkdown(prefix: string, title: string, extensionId: string, recordId: string) {
  return `[${prefix}${referenceLabel("", title).replace(FORMATTING, "\\$&")}](${referenceHref(extensionId, recordId)})`;
}

// Markdown text with its escaped punctuation as a reader sees it.
export const unescaped = (markdown: string) => markdown.replace(/\\([!-/:-@[-`{-~])/g, "$1");

// A link to a record over words that are Markdown already, which keep their
// formatting.
export function referenceOver(markdown: string, extensionId: string, recordId: string) {
  const label = referenceLabel("", markdown).replace(/\\.|[[\]]|\\$/gu, (m) => (m.length > 1 ? m : `\\${m}`));
  return `[${label}](${referenceHref(extensionId, recordId)})`;
}

// Words a reference keyword cannot be, since "<word>:" starts a link.
export const RESERVED_KEYWORDS = ["aquamarine", "data", "file", "ftp", "http", "https", "javascript", "mailto", "tel"];

// A trigger the person is typing, a prefix such as "@" or a keyword such as
// "people:", at the start of the text or after a space or an opening
// bracket, followed by the start of a name. `trigger` is a keyword in lower case.
export function typedReference(before: string, prefixes: string[], keywords: string[] = []): { trigger: string; query: string; length: number } | null {
  const chars = prefixes.map((p) => p.replace(/[$^]/g, "\\$&")).join("");
  if (chars) {
    const m = before.match(new RegExp(`(?:^|[\\s(])([${chars}])([^\\s${chars}\\[\\]()]{0,40})$`, "u"));
    if (m) return { trigger: m[1], query: m[2], length: m[1].length + m[2].length };
  }
  if (!keywords.length) return null;
  const m = before.match(new RegExp(`(?:^|[\\s(])(${keywords.join("|")}):([^\\s\\[\\]()]{0,40})$`, "iu"));
  return m ? { trigger: `${m[1].toLowerCase()}:`, query: m[2], length: m[1].length + 1 + m[2].length } : null;
}
