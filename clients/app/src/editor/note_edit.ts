import { INSERT_AFTER } from "./marks";

// A line that an agent edits in an open note (routes/ai/note_edits.rs).

export interface LineChange { id: string; tool: string; arguments: Record<string, unknown>; at: string }

// The member's last edit of the note, as `GET /records/page/:id/marks` answers
// it: the changes this app has to decide, and those in the note.
export interface NoteEdit {
  run_id: string;
  name: string | null;
  status: "running" | "done" | "failed" | "cancelled";
  error: string | null;
  held: LineChange[];
  made: LineChange[];
}

const text = (value: unknown) => (typeof value === "string" ? value : "");
const inserts = (change: Pick<LineChange, "tool">) => change.tool === INSERT_AFTER;
// The line that a change is about, and the text it writes.
export const lineOf = (change: Pick<LineChange, "tool" | "arguments">) => text(change.arguments[inserts(change) ? "after" : "line"]);
export const textOf = (change: Pick<LineChange, "arguments">) => text(change.arguments.text);

const lines = (body: string) => body.split("\n").map((line) => (line.endsWith("\r") ? line.slice(0, -1) : line));

// What a change is in the note as it reads now: `fits`, with the text it
// leaves (none for new lines, which change no line); `written`, when the member
// wrote after the line, with the arguments that keep their words; or `gone`.
export type Fit =
  | { kind: "fits"; body: string | null }
  | { kind: "written"; arguments: Record<string, unknown> }
  | { kind: "gone" };

export function fitOf(change: Pick<LineChange, "tool" | "arguments">, body: string): Fit {
  const line = lineOf(change);
  const now = lines(body);
  const same = now.flatMap((l, i) => (l === line ? [i] : []));
  if (same.length === 1) {
    if (inserts(change)) return { kind: "fits", body: null };
    const all = body.split("\n");
    all[same[0]] = textOf(change) + (all[same[0]].endsWith("\r") ? "\r" : "");
    return { kind: "fits", body: all.join("\n") };
  }
  const after = same.length || !line.trim() ? [] : now.filter((l) => l.startsWith(line));
  if (after.length !== 1) return { kind: "gone" };
  return { kind: "written", arguments: inserts(change)
    ? { ...change.arguments, after: after[0] }
    : { ...change.arguments, line: after[0], text: textOf(change) + after[0].slice(line.length) } };
}

// Whether the lines a change wrote are in the note as it left them.
export function stands(change: Pick<LineChange, "arguments">, body: string) {
  const now = new Set(lines(body));
  return lines(textOf(change)).every((line) => !line.trim() || now.has(line));
}
