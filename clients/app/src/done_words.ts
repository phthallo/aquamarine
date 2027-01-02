import { CORE, headingText, summaryText } from "./ai_session";
import { noteTitle, titleDay } from "./format";
import type { AiAction } from "./types";

// A change that is done, in words: "Added to", "Bakeries to try", "". `name`
// is what it changed, which can be a link. `rest` starts with its own space
// or punctuation.
export interface DoneWords { lead: string; name: string; rest: string }

const PAST: Record<string, string> = {
  Add: "Added", Archive: "Archived", Change: "Changed", Complete: "Completed", Create: "New", Delete: "Deleted", Draft: "Drafted", Edit: "Edited",
  Finish: "Finished", Hand: "Handed", Link: "Linked", Make: "Made", Mark: "Marked", Merge: "Merged", Move: "Moved", Pause: "Paused", Publish: "Published",
  Remove: "Removed", Rename: "Renamed", Reopen: "Reopened", Restore: "Restored", Resume: "Resumed", Schedule: "Scheduled", Skip: "Skipped", Start: "Started", Stop: "Stopped",
  Take: "Took", Unschedule: "Unscheduled"
};

// The first quoted name in `text`, which can hold quotes itself, and what
// stands around it.
export function quoted(text: string) {
  const start = text.indexOf("“");
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < text.length; i++) {
    if (text[i] === "“") depth++;
    else if (text[i] === "”" && !--depth) return { before: text.slice(0, start).trim(), name: text.slice(start + 1, i), after: text.slice(i + 1) };
  }
  return null;
}

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

// What a change did, from its tool, its arguments and the names in its
// summary. Null where the app has no words for it: a tool of an extension or
// of another server, a line of the instructions, which needs its quotes, a note
// that the summary doesn't name, and an old change kept without its arguments. A list of finished runs sends none
// (working.ts), which `arguments` left out says.
export function doneWords(action: Pick<AiAction, "tool" | "remote" | "summary" | "moves"> & { arguments?: AiAction["arguments"] }): DoneWords | null {
  const { tool, arguments: args } = action;
  if (action.remote || tool === "instructions_remove_line" || !(action.moves || CORE[tool] || tool === "facts_end") || (args && !Object.keys(args).length)) return null;
  const found = quoted(summaryText(action));
  const [verb = "", ...others] = found?.before.split(" ") ?? [];
  const past = PAST[verb];
  if (!found || !past) return null;
  const { name, after } = found;
  const lead = [past, ...others].join(" ").replace(/^(\S+) (?:entries|task|event|project|routine|tag)(?= |$)/, verb === "Create" ? "$&" : "$1");
  // The section is where the text went, and a day's note is only a date.
  if (tool === "notes_upsert" || tool === "notes_replace_section") {
    const section = headingText(text(args?.section ?? args?.heading)) || quoted(after)?.name;
    const day = titleDay(quoted(action.summary)?.name ?? "") ? `, ${name}` : "";
    return section ? { lead, name: section, rest: day } : { lead, name, rest: "" };
  }
  // "Remove “Buy oats” from “Food”": the line is gone, the note is there.
  const from = tool === "notes_replace_line" && verb === "Remove" ? quoted(after) : null;
  if (from) return { lead: `${lead} “${name}” ${from.before}`, name: from.name, rest: "" };
  // The server cuts a long title.
  const title = tool.endsWith("_create") && name.endsWith("...") ? text(args?.title ?? args?.name) : "";
  const rest = after.replace(/^( (?:into|to|in) )“([^“”]*)”$/, "$1$2").replace(/(^: |, )(rename|move)(?= (?:to|into) “)/g, "$1$2d");
  return { lead, name: title ? noteTitle({ title }) : name, rest };
}

// A change's line: what it did once it is done, else what it would do.
export function changeText(action: Parameters<typeof doneWords>[0], done = (action as Partial<AiAction>).status === "applied") {
  const words = done && doneWords(action);
  return words ? `${words.lead} ${words.name}${words.rest}` : summaryText(action);
}
