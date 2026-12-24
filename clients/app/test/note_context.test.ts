import { describe, it, expect } from "vitest";
import { fromMarkdown } from "../src/editor/markdown_doc";
import { richBlocks } from "../src/editor/suggest_rich";
import { lineAt, sourceBlocks, SuggestionTracker, Vocabulary, type Known } from "../src/suggestions";
import { contextAt, noteContext } from "../src/note_context";
import { todoLines } from "../src/todo_lines";
import { decide } from "../src/suggest_policy";

const TUESDAY = "2026-11-03";
const known: Known = {
  notes: [],
  records: ["Alice", "Bob", "Greg"].map((name, i) => ({ extensionId: "people", recordId: `p${i}`, name, prefix: "@", collection: "People", person: true })),
  tags: []
};

// Each line of a whole note that gets a task or event, with tasks on Auto
// and events on Suggest: "auto", "show", or left out when nothing is offered. A line
// offers one from a day on it (note_suggestions.tsx localKind) or from
// reading as a to-do (todoLines), weighed by the note's context.
function offered(title: string, body: string, blocks = sourceBlocks(body)) {
  const visible = new SuggestionTracker(() => new Vocabulary(known), { today: () => TUESDAY }).update({ blocks, caret: null, changed: false }).visible;
  const context = noteContext({ title, body, people: known.records.map((r) => r.name) });
  const todos = todoLines(blocks);
  const out: Record<string, { decision: string; due?: string | null }> = {};
  blocks.forEach((b, i) => {
    const day = visible.find((v) => v.kind === "date" && v.from >= b.from && v.to <= b.from + b.text.length);
    const p = Math.max(day?.confidence ?? 0, todos.get(i) ?? 0);
    if (!p) return;
    const kind = b.task || todos.has(i) ? "task" : "event";
    const at = day ? day.from - b.from : 0;
    const decision = decide({ kind, p, autonomy: kind === "task" ? "auto" : "suggest", moment: "settle", context: contextAt(context, b.text, at) });
    if (decision === "hide") return;
    const ref = day?.refs[0];
    out[lineAt(b.text, at).replace(/^\s*-\s+/, "")] = { decision, ...(kind === "task" ? { due: ref?.kind === "date" ? ref.date : null } : {}) };
  });
  return out;
}

const decisions = (title: string, body: string) => Object.fromEntries(Object.entries(offered(title, body)).map(([line, o]) => [line, o.decision]));

// Whole notes, and what the note reads as.
const NOTES: { name: string; title: string; body: string; want: Record<string, string>; kind?: string | null }[] = [
  {
    name: "study notes on a novel",
    title: "The Great Gatsby ch. 3",
    kind: "study",
    body: [
      "# Chapter 3",
      "- Gatsby throws a party every saturday",
      "- Nick must decide whether to tell Tom on Friday",
      "- theme: the green light as hope",
      "> \"Can't repeat the past?\" he cried, on friday",
      "- Daisy meets Gatsby at Nick's on thursday afternoon"
    ].join("\n"),
    want: {}
  },
  {
    name: "essay notes with the writer's own to-do",
    title: "Hamlet essay notes",
    kind: "study",
    body: [
      "- Hamlet must decide by act 3 whether Claudius is guilty",
      "- Ophelia dies in act 4, on a monday in the play",
      "- finish essay draft by fri"
    ].join("\n"),
    want: { "finish essay draft by fri": "auto" }
  },
  {
    name: "test cases with a code block",
    title: "Checkout test cases",
    kind: "technical",
    body: [
      "## Submit",
      "- Given the user clicks submit on Monday, expect a confirmation email",
      "- When the token expires tomorrow the user is logged out",
      "- expected: `status == 401`",
      "```",
      "call api tomorrow",
      "```"
    ].join("\n"),
    want: {}
  },
  {
    name: "a recipe",
    title: "Sticky wings",
    kind: "recipe",
    body: [
      "## Method",
      "- preheat the oven to 200C",
      "- marinate overnight and bake tomorrow",
      "- check the wings at 6pm, stir the sauce for 5 minutes",
      "- serves 4"
    ].join("\n"),
    want: {}
  },
  {
    name: "study notes ending in a to-do list",
    title: "Gatsby revision",
    kind: "study",
    body: [
      "- Gatsby throws a party every saturday",
      "- Nick must decide whether to tell Tom on Friday",
      "",
      "## To do",
      "- return the book to the library by friday"
    ].join("\n"),
    want: { "return the book to the library by friday": "auto" }
  },
  {
    name: "numbered test steps",
    title: "Signup spec",
    kind: "technical",
    body: [
      "1. Open `/signup` on Monday",
      "2. Email the user a code",
      "3. Expected: the code expires tomorrow"
    ].join("\n"),
    want: {}
  },
  {
    name: "work notes on code with the writer's own errands",
    title: "API migration",
    kind: "technical",
    body: [
      "- `getUser()` returns null when the token expires",
      "- the endpoint moves to v2 on friday",
      "- ping Greg about the rollout tmrw",
      "- deploy the fix friday"
    ].join("\n"),
    want: { "ping Greg about the rollout tmrw": "auto", "deploy the fix friday": "auto" }
  },
  {
    name: "a personal note about a book",
    title: "Weekend",
    kind: null,
    body: [
      "- read chapter 5 of Gatsby by sunday",
      "- book club thursday 7pm",
      "- Nick's party scene is the best one"
    ].join("\n"),
    want: { "read chapter 5 of Gatsby by sunday": "auto", "book club thursday 7pm": "show" }
  },
  {
    name: "a personal note",
    title: "This week",
    kind: null,
    body: [
      "- dentist fri 3pm",
      "- call the landlord",
      "- pay rent tomorrow",
      "- lunch with Alice on thursday"
    ].join("\n"),
    want: { "dentist fri 3pm": "show", "call the landlord": "auto", "pay rent tomorrow": "auto", "lunch with Alice on thursday": "show" }
  },
  {
    name: "meeting notes about others' tasks",
    title: "Team sync",
    kind: null,
    body: [
      "Attendees: Alice, Bob",
      "- Alice sends the deck friday",
      "- Bob reviews the spec on monday",
      "- I need to book the room for thursday"
    ].join("\n"),
    want: { "Alice sends the deck friday": "show", "Bob reviews the spec on monday": "show", "I need to book the room for thursday": "auto" }
  },
  {
    name: "journal entries after the time that Capture wrote",
    title: "2026-11-03",
    kind: null,
    body: [
      "## Plans",
      "**14:00** swimming friday called off",
      "",
      "## Journal",
      "",
      "**10:26** gym friday called off",
      "",
      "**10:31** dentist friday 3pm is cancelled",
      "",
      "**10:40:12** party friday postponed",
      "",
      "**10:52** should i call the bank friday?",
      "",
      "**10:58** tired",
      "yoga friday called off",
      "",
      // Shift+Enter in Edit writes the backslash.
      "**11:01** choir friday called off\\",
      "tired",
      "",
      "**11:02** shopping",
      " # notes",
      "",
      "**11:05** pay rent tomorrow",
      "",
      "**11:20** quiet morning",
      "lunch with Alice on thursday"
    ].join("\n"),
    want: { "pay rent tomorrow": "auto", "lunch with Alice on thursday": "show" }
  }
];

describe("whole notes: tasks and events only where they are the writer's", () => {
  for (const note of NOTES) {
    it(note.name, () => {
      expect(noteContext({ title: note.title, body: note.body }).kind).toBe(note.kind ?? null);
      expect(decisions(note.title, note.body)).toEqual(note.want);
    });
  }

  // The rich editor has all lines of an entry in one block.
  it("reads each line of a journal entry by itself in the rich editor", () => {
    const { title, body, want } = NOTES.find((n) => n.name.startsWith("journal entries"))!;
    const rich = offered(title, body, richBlocks(fromMarkdown(body).doc));
    expect(Object.fromEntries(Object.entries(rich).map(([line, o]) => [line, o.decision]))).toEqual(want);
  });

  it("never applies anything without asking where the person chose Suggest anyway", () => {
    expect(decide({ kind: "task", p: 0.9, autonomy: "auto", moment: "settle", context: 0.9 })).toBe("show");
    expect(decide({ kind: "person", p: 0.95, autonomy: "auto", moment: "settle", context: 0.2 })).toBe("show");
  });
});

describe("a list of to-dos", () => {
  it("makes every item a task, due only where a day is written", () => {
    const body = ["- call the landlord", "- mail something to jenny", "- finish the workshop", "- lab 4001 homework", "- call gary", "- finish the report by december 4th"].join("\n");
    expect(offered("Monday", body)).toEqual({
      "call the landlord": { decision: "auto", due: null },
      "mail something to jenny": { decision: "auto", due: null },
      "finish the workshop": { decision: "auto", due: null },
      "lab 4001 homework": { decision: "auto", due: null },
      "call gary": { decision: "auto", due: null },
      "finish the report by december 4th": { decision: "auto", due: "2026-12-04" }
    });
  });

  it("leaves a list of other things alone", () => {
    expect(offered("Packing", ["- passport", "- charger", "- call mum", "- socks"].join("\n"))).toEqual({ "call mum": { decision: "auto", due: null } });
    expect(offered("Done", ["- called mum", "- did the laundry?", "- groceries", "- pay rent"].join("\n"))).toEqual({ "pay rent": { decision: "auto", due: null } });
  });
});
