import type { Store } from "./store";
import type { Member, Parsed } from "./types";
import { fmtDay, fmtMinutes } from "./format";
import { PRIORITIES, REPEATS } from "./task_choices";

// A task line typed without the AI: "- [ ] call mum", "[ ] call mum".
export const TASK_LINE = /^\s*(?:-\s*)?\[\s?\]\s+(.+)$/;

// A checkbox line for a task. A title saved with a box of its own, as
// captures once kept "[ ] milk", gets no second one.
export function checkboxLine(title: string, done: boolean) {
  return `- [${done ? "x" : " "}] ${title.replace(/^\s*(?:(?:[-*+]\s+)?\[[ xX]\]\s+)+/, "")}`;
}

// The task text of the line the caret is on, or null when that line is
// not a task line.
export function taskAtCaret(text: string, caret: number) {
  const start = caret === 0 ? 0 : text.lastIndexOf("\n", caret - 1) + 1;
  const end = text.indexOf("\n", caret);
  const line = text.slice(start, end < 0 ? text.length : end);
  return line.match(TASK_LINE)?.[1].trim() || null;
}

// The device's copy of the server's "@name" rule (`captures::take_member`),
// for when a draft may not be sent to be parsed: lower case, without accents.
const fold = (text: string) => text.normalize("NFD").replace(/\p{M}/gu, "").toLowerCase();
const MENTION = /(^|\s)@([\p{L}\p{N}][\p{L}\p{N}_'’-]*)(?:[ \t]+([\p{L}\p{N}][\p{L}\p{N}_'’-]*))?/gu;

// The member an "@name" in `line` names, and the line without it. A full
// name wins over a first name, and a first name two members share names
// nobody. Only a workspace with other members has anyone to name.
export function takeMember(line: string, members: readonly Member[]): { title: string; member: Member } | null {
  if (members.length < 2) return null;
  const named = (name: string) => {
    const only = (found: readonly Member[]) => (found.length === 1 ? found[0] : undefined);
    const words = (m: Member) => m.name.trim().split(/\s+/);
    return only(members.filter((m) => fold(words(m).join(" ")) === fold(name)))
      ?? only(members.filter((m) => fold(words(m)[0] ?? "") === fold(name)));
  };
  for (const match of line.matchAll(MENTION)) {
    const [whole, , first, second] = match;
    const tries: [string, string][] = second ? [[`${first} ${second}`, whole], [first!, whole.slice(0, whole.indexOf(first!) + first!.length)]] : [[first!, whole]];
    const found = tries.map(([name, text]) => [named(name), text] as const).find(([member]) => member);
    if (!found) continue;
    const [member, text] = found;
    const title = (line.slice(0, match.index) + line.slice(match.index + text.length)).replace(/\s{2,}/g, " ").trim();
    // A line of only the name is a task called that name.
    if (title) return { title, member: member! };
  }
  return null;
}

// What the rule-based parser read from a task line, as the parts of one line:
// "Task", the title, then the time and the other fields it found.
export function describeParsed(store: Store, parsed: Parsed) {
  const today = store.today?.date || "";
  const parts = ["Task", parsed.title];
  if (parsed.scheduled_at) parts.push(`${fmtDay(parsed.due_on || today, today)} ${store.clock(parsed.scheduled_at)}`);
  else if (parsed.due_on) parts.push(fmtDay(parsed.due_on, today));
  if (parsed.duration_minutes) parts.push(fmtMinutes(parsed.duration_minutes));
  if (parsed.recurrence) parts.push(REPEATS.find(([value]) => value === parsed.recurrence)?.[1] || parsed.recurrence);
  if (parsed.location) parts.push(`@ ${parsed.location}`);
  parts.push(...parsed.tags.map((t) => `#${t}`));
  const project = parsed.project_id ? store.projects.get(parsed.project_id) : undefined;
  if (project) parts.push(project.name);
  if (parsed.priority > 0 && PRIORITIES[parsed.priority]) parts.push(PRIORITIES[parsed.priority][1]);
  const assignee = store.memberName(parsed.assignee_id);
  if (assignee) parts.push(`For ${assignee}`);
  return parts;
}
