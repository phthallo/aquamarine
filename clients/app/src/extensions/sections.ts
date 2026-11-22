export interface SectionEdit { heading: string; mode: "append" | "replace"; text: string }

interface Section { heading: string | null; lines: string[] }

const HEADING = /^##\s+(.+?)\s*#*\s*$/;
const FENCE = /^\s*(```|~~~)/;

// A Markdown body split at its level-two headings. The first section, with a
// null heading, is the text before the first one; headings inside fenced
// code are text.
function split(body: string): Section[] {
  const sections: Section[] = [{ heading: null, lines: [] }];
  let fenced = false;
  for (const line of body.split("\n")) {
    if (FENCE.test(line)) fenced = !fenced;
    const match = fenced ? null : HEADING.exec(line);
    if (match) sections.push({ heading: match[1], lines: [line] });
    else sections[sections.length - 1].lines.push(line);
  }
  return sections;
}

const key = (heading: string) => heading.replace(/\s+/g, " ").trim().toLowerCase();

export function headings(body: string): string[] {
  return split(body).flatMap((s) => (s.heading == null ? [] : [s.heading]));
}

// `body` with each edit applied to the section it names: append adds the
// text at the end, replace swaps the section's text and keeps its heading. A
// heading the body lacks becomes a new section at the end. Sections no edit
// names keep their text; only the blank lines between sections are redone.
export function applyEdits(body: string, edits: SectionEdit[]): string {
  const sections = split(body);
  for (const edit of edits) {
    const text = edit.text.trim();
    if (!text) continue;
    const name = key(edit.heading.replace(/^#+/, ""));
    let section = sections.find((s) => (name ? s.heading != null && key(s.heading) === name : s.heading == null));
    if (!section) {
      section = { heading: edit.heading.trim(), lines: [`## ${edit.heading.trim()}`] };
      sections.push(section);
    }
    const head = section.heading == null ? [] : [section.lines[0]];
    const old = (section.heading == null ? section.lines : section.lines.slice(1)).join("\n").trim();
    const next = edit.mode === "append" && old ? `${old}\n\n${text}` : text;
    section.lines = [...head, ...(head.length ? [""] : []), ...next.split("\n"), ""];
  }
  return sections
    .map((s) => s.lines.join("\n").replace(/\n+$/, ""))
    .filter((s) => s.trim())
    .join("\n\n")
    .concat("\n");
}
