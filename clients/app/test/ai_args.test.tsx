// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { render } from "solid-js/web";
import { ActionArgs } from "../src/screens/ai_args";
import { AiRunView } from "../src/screens/ai_bar";
import { fmtTime } from "../src/format";
import type { Store } from "../src/store";
import type { AiAction, AiRun } from "../src/types";

const action = (tool: string, args: Record<string, unknown>, more: Partial<AiAction> = {}): AiAction => ({
  id: "a1", tool, summary: "", arguments: args, status: "proposed", error: null, remote: false, server: null, undoable: true, client: null, created_at: "2026-12-13T09:00:00Z", ...more
});
const daily = { id: "p1", title: "2026-12-13", body: "# 13 December\n\n- Buy milk" };
const store = {
  pages: new Map([[daily.id, daily]]),
  tasks: new Map(),
  today: { date: "2026-12-13" },
  logContext: (title: string) => ({ today: "2026-12-13", order: "dmy", title })
} as unknown as Store;

function show(a: AiAction) {
  const el = document.createElement("div");
  render(() => <ActionArgs action={a} store={store} />, el);
  return {
    added: [...el.querySelectorAll("ins")].map((n) => n.textContent),
    removed: [...el.querySelectorAll("del")].map((n) => n.textContent),
    diff: el.querySelector(".ai-diff")?.textContent ?? null,
    names: [...el.querySelectorAll("dt")].map((n) => n.textContent),
    values: [...el.querySelectorAll("dd")].map((n) => n.textContent)
  };
}

describe("a proposed change's details", () => {
  it("shows a line added to a note as an addition after what the note holds", () => {
    const { added, diff, names } = show(action("notes_append", { id: "p1", text: "- Call mum about xmas plans" }));
    expect(added.join("")).toContain("- Call mum about xmas plans");
    expect(diff).toContain("- Buy milk");
    expect(names).toEqual([]);
  });

  it("shows only the new text once the note already holds it, or for a section or a daily note by date", () => {
    for (const a of [
      action("notes_append", { id: "p1", text: "- Call mum" }, { status: "applied" }),
      action("notes_replace_section", { id: "p1", heading: "Health", text: "- Call mum" }),
      action("notes_append", { date: "today", text: "- Call mum" })
    ]) {
      const { added, removed, diff } = show(a);
      expect(added.join("")).toBe("- Call mum");
      expect(removed).toEqual([]);
      expect(diff).not.toContain("Buy milk");
    }
  });

  it("shows only the entries a section lacks as added", () => {
    const { added, diff } = show(action("notes_upsert", { id: "p1", section: "13 December", entries: ["Buy milk", "Call mum"] }));
    expect(added.join("")).toContain("- Call mum");
    expect(added.join("")).not.toContain("milk");
    expect(diff).toContain("- Buy milk");
  });

  it("lists everything a change sends to another server, as text", () => {
    const sent = (tool: string, summary: string, args: Record<string, unknown>) => {
      const { diff, names, values } = show(action(tool, args, { remote: true, server: "Work", summary }));
      expect(diff).toBeNull();
      return names.map((name, i) => [name, values[i]]);
    };
    const issue = { owner: "mona", repo: "notes", issue_number: 12 };
    expect(sent("notes_append", "Append to a note", { id: "p1", text: "- Call mum" })).toEqual([["Id", "p1"], ["Text", "- Call mum"]]);
    expect(sent("github__github_comment", "Comment on mona/notes#12", { ...issue, body: "Fixed.\n\nThanks!" })).toEqual([["Body", "Fixed.\n\nThanks!"]]);
    expect(sent("github__github_open_issue", "Open an issue in mona/notes: “Typo”", { owner: "mona", repo: "notes", title: "Typo", body: "Page 2", labels: ["bug", "docs"] }))
      .toEqual([["Title", "Typo"], ["Body", "Page 2"], ["Labels", "bug, docs"]]);
    // An edit replaces the whole list.
    expect(sent("github__github_edit_issue", "Edit mona/notes#12", { ...issue, labels: [], assignees: ["mona"] }))
      .toEqual([["Labels", "Remove all labels"], ["Replace assignees with", "mona"]]);
    // The title names another issue.
    expect(sent("work__comment", "Comment on mona/notes#123", { ...issue, body: "Hi" }))
      .toEqual([["Owner", "mona"], ["Repo", "notes"], ["Issue number", "12"], ["Body", "Hi"]]);
    expect(sent("work__save", "Save", { dryRun: false, item: { name: "Tea", tags: ["a, b", "c"] }, note: null, text: "" }))
      .toEqual([["Dry run", "No"], ["Item", "Name: Tea\nTags:\n  a, b\n  c"], ["Note", "None"], ["Text", "Empty"]]);
    // Two objects, and an item of two lines, read as that many items.
    expect(sent("work__save", "Save", { fields: [{ name: "Tea", value: 1 }, { name: "Jam", value: 2 }], notes: ["a\nb", "c"] }))
      .toEqual([["Fields", "- Name: Tea\n  Value: 1\n- Name: Jam\n  Value: 2"], ["Notes", "- a\n  b\n- c"]]);
  });

  it("offers the rest of a long text sent to another server", () => {
    const el = document.createElement("div");
    const body = Array.from({ length: 13 }, (_, i) => `Line ${i + 1}`).join("\n");
    render(() => <ActionArgs action={action("work__comment", { title: "Hi", body }, { remote: true, server: "Work" })} />, el);
    document.body.append(el);
    const buttons = [...el.querySelectorAll("button")];
    expect(buttons.map((b) => [b.textContent, b.getAttribute("aria-expanded")])).toEqual([["More", "false"]]);
    buttons[0].click();
    expect([el.querySelector("button")!.textContent, el.querySelector("button")!.getAttribute("aria-expanded")]).toEqual(["Less", "true"]);
    el.remove();
  });

  it("shows an edit to a note as what it removes and adds", () => {
    const { added, removed } = show(action("notes_update", { id: "p1", body: "# 13 December\n\n- Buy bread" }));
    expect(removed.join("")).toContain("milk");
    expect(added.join("")).toContain("bread");
  });

  it("lists the arguments of a change to anything other than a note's text or a task, without ids or ISO dates", () => {
    const { diff, names, values } = show(action("events_create", { title: "Dentist", starts_on: "2026-12-14", calendar_id: "c1" }));
    expect(diff).toBeNull();
    expect(names).toEqual(["title", "starts_on"]);
    expect(values).toEqual(["Dentist", "tomorrow"]);
  });

  // Whatever zone the device is in, at least one of these is far from it.
  it.each([
    ["Pacific/Auckland", "tomorrow 11:30"],
    ["America/Los_Angeles", "today 14:30"]
  ])("show a time on the workspace's clock, in %s", (timezone, late) => {
    const inZone = { ...store, timezone, cachedEvents: () => [], clock: (at: string) => fmtTime(at, "24h", timezone) } as unknown as Store;
    const el = document.createElement("div");
    render(() => <ActionArgs action={action("events_create", { starts_at: "2026-12-14T00:30", ends_at: "2026-12-13T22:30:00Z" })} store={inZone} />, el);
    expect([...el.querySelectorAll("dd")].map((n) => n.textContent)).toEqual(["tomorrow 00:30", late]);
  });

  it("show a new event's times on the clock of the timezone it names", () => {
    const inZone = { ...store, timezone: "UTC", cachedEvents: () => [] } as unknown as Store;
    vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-13T09:00:00Z") });
    const el = document.createElement("div");
    render(() => <ActionArgs action={action("events_create", { starts_at: "2026-12-14T09:00", ends_at: "2026-12-13T23:00:00Z", timezone: "Australia/Sydney" })} store={inZone} />, el);
    expect([...el.querySelectorAll("dd")].map((n) => n.textContent)).toEqual(["tomorrow 09:00", "tomorrow 10:00", "Australia/Sydney"]);
    vi.useRealTimers();
  });

  it("are open in a run while a change to another server waits for an answer", () => {
    const comment = (id: string, status: AiAction["status"]) => action("work__comment", { body: "Hi" }, { id, status, remote: true, server: "Work", summary: "Comment" });
    const run: AiRun = { id: "r1", conversation_id: "c1", prompt: "", reply: null, status: "done", error: null, question: null, actions: [comment("a1", "proposed"), comment("a2", "applied")], created_at: "2026-12-13T09:00:00Z" };
    const el = document.createElement("div");
    render(() => <AiRunView run={run} />, el);
    expect([...el.querySelectorAll("details")].map((d) => [d.querySelector("summary")!.textContent, d.open])).toEqual([["Will be sent to Work", true], ["Sent to Work", false]]);
  });

  it("leaves out the versions that a canvas change was made from", () => {
    const { names } = show(action("notes_edit_canvas", { id: "p1", remove: ["c1"], version: "v1", card_versions: [{ card: "c1", version: "v2" }] }));
    expect(names).toEqual(["remove"]);
  });

  it("have a fold in a past run only when there is something in it", () => {
    const actions = [
      action("notes_archive", { id: "p1" }),
      action("tasks_create", { title: "Call mum" }),
      action("notes_create", { title: "Trip", body: "" }),
      action("notes_append", { id: "p1", text: "- Call mum" }),
      action("tasks_update", { id: "t1", due_on: "2026-12-14" }),
      action("notes_archive", { id: "p1" }, { remote: true, server: "Work", status: "applied" })
    ];
    const run: AiRun = { id: "r1", conversation_id: "c1", prompt: "", reply: null, status: "done", error: null, question: null, actions, created_at: "2026-12-13T09:00:00Z" };
    const el = document.createElement("div");
    render(() => <AiRunView run={run} />, el);
    expect([...el.querySelectorAll(".ai-actions > li")].map((li) => li.querySelector("summary")?.textContent ?? null))
      .toEqual([null, null, "Details", "Details", "Details", "Sent to Work"]);
  });
});
