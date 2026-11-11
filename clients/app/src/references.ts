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

export function referenceMarkdown(prefix: string, title: string, extensionId: string, recordId: string) {
  return `[${referenceLabel(prefix, title).replace(/[[\]\\]/g, "\\$&")}](${referenceHref(extensionId, recordId)})`;
}

// A prefix the person is typing: at the start of the text or after a space
// or an opening bracket, followed by the start of a name.
export function typedReference(before: string, prefixes: string[]): { prefix: string; query: string; length: number } | null {
  if (!prefixes.length) return null;
  const chars = prefixes.map((p) => p.replace(/[$^]/g, "\\$&")).join("");
  const m = before.match(new RegExp(`(?:^|[\\s(])([${chars}])([^\\s${chars}\\[\\]()]{0,40})$`, "u"));
  return m ? { prefix: m[1], query: m[2], length: m[1].length + m[2].length } : null;
}
