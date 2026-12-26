// @vitest-environment jsdom
import { describe, it, expect, onTestFinished, vi } from "vitest";
import { createSignal } from "solid-js";
import { render } from "solid-js/web";
import { ChangeSet } from "../src/ui/change-set";
import { countLabel, groupLabel, kindSummary, rowLabel, summaryText } from "../src/ai_session";
import { usesTexts } from "../src/linked_changes";
import type { AiAction } from "../src/types";

// Stands in for the WebAssembly's download, which a slow network delays.
const wasm = vi.hoisted(() => ({ loaded: true, ready: Promise.resolve() }));
vi.mock("../src/wasm", () => ({ wasmLoaded: () => wasm.loaded, get wasmReady() { return wasm.ready; } }));

const task = (id: string, title: string) => ({ id, run_id: "r1", tool: "tasks_create", summary: `Add task “${title}”`, arguments: { title }, status: "proposed" }) as unknown as AiAction;

function buttons(actions: AiAction[]) {
  const el = document.body.appendChild(document.createElement("div"));
  const dispose = render(() => <ChangeSet label="Changes" actions={actions} decide={() => {}} item={(a, tick) => <li>{tick}{a.summary}</li>} />, el);
  onTestFinished(() => { dispose(); el.remove(); });
  return [...el.querySelectorAll(".uc-decide button")].map((b) => b.textContent);
}

describe("ChangeSet", () => {
  // A set of one read "Dismiss all", as the AI bar showed it.
  it("says on its button what accepting does and to how many", () => {
    const done = { ...task("a3", "Water the plants"), tool: "tasks_complete" } as AiAction;
    expect(buttons([task("a1", "Call the bank")])).toEqual(["Add", "Dismiss"]);
    expect(buttons([task("a1", "Call the bank"), task("a2", "Pay rent")])).toEqual(["Add 2", "Dismiss all"]);
    expect(buttons([task("a1", "Call the bank"), task("a2", "Pay rent"), done])).toEqual(["Accept 3", "Dismiss all"]);
  });

  // A card whose changes can be decided and can grow while it is open.
  function open(start: AiAction[], passed: string[] | ((id: string) => boolean) = []) {
    const [actions, setActions] = createSignal(start);
    const decided: string[][] = [];
    const el = document.body.appendChild(document.createElement("div"));
    const dispose = render(() => (
      <ChangeSet label="Changes" actions={actions()} passed={(a) => (typeof passed === "function" ? passed(a.id) : passed.includes(a.id))} item={(a, tick) => <li>{tick}{a.summary}</li>} decide={(chosen) => {
        const ids = chosen.map((a) => a.id);
        decided.push(ids);
        setActions(actions().map((a) => (ids.includes(a.id) ? { ...a, status: "applied" } : a)));
      }} />
    ), el);
    onTestFinished(() => { dispose(); el.remove(); });
    return {
      decided, setActions,
      notice: () => el.querySelector(".wait-reason")?.textContent,
      ticks: () => [...el.querySelectorAll<HTMLInputElement>(".uc-tick")],
      accept: () => el.querySelector<HTMLButtonElement>(".uc-decide .accept")!
    };
  }

  // The change left had no tick and a disabled "Accept 0".
  it.each([
    ["a change the person unticked", []],
    ["an event whose time had passed", ["a2"]]
  ])("accepts part of a set and then the rest: %s", (_, passed) => {
    const card = open([task("a1", "Call the bank"), task("a2", "Pay rent")], passed);
    if (!passed.length) card.ticks()[1].click();
    expect(card.accept().textContent).toBe("Add 1");
    card.accept().click();
    expect([card.accept().textContent, card.accept().disabled]).toEqual(["Add", false]);
    card.accept().click();
    expect(card.decided).toEqual([["a1"], ["a2"]]);
  });

  it("starts a change that joins an open card unticked when its time has passed, and keeps the person's ticks", () => {
    const first = [task("a1", "Call the bank"), task("a2", "Pay rent"), task("a3", "Dentist")];
    const card = open(first, ["a3", "a4"]);
    card.ticks()[1].click();
    card.ticks()[2].click();
    card.setActions([...first, task("a4", "Stand-up"), task("a5", "Post the letter")]);
    expect(card.ticks().map((t) => t.checked)).toEqual([true, false, true, false, true]);
  });

  // The last time of a repeating event is known once the WebAssembly loads.
  it("unticks a repeating event that ended when that is known after the card opens, except one the person ticked", async () => {
    let load = () => {};
    Object.assign(wasm, { loaded: false, ready: new Promise<void>((done) => { load = () => { wasm.loaded = true; done(); }; }) });
    onTestFinished(load);
    const card = open([task("a1", "Swim class"), task("a2", "Choir"), task("a3", "Pay rent")], (id) => wasm.loaded && id !== "a3");
    card.ticks()[1].click();
    card.ticks()[1].click();
    load();
    await wasm.ready;
    expect(card.ticks().map((t) => t.checked)).toEqual([false, true, true]);
  });

  // Accepting only the skipped day lost that time of the series.
  it("keeps the two changes of a moved time of a repeating event together", () => {
    const skip = { ...task("a1", "Standup"), tool: "events_update", arguments: { id: "s1", excluded_dates: ["2026-12-24"] } } as AiAction;
    const moved = { ...task("a2", "Standup"), tool: "events_create", arguments: { series_id: "s1", original_date: "2026-12-24" } } as AiAction;
    const card = open([skip, moved, task("a3", "Pay rent")], ["a2"]);
    const ticks = () => card.ticks().map((t) => t.checked);
    expect(ticks()).toEqual([false, false, true]);
    card.ticks()[0].click();
    expect(ticks()).toEqual([true, true, true]);
    card.ticks()[1].click();
    expect(ticks()).toEqual([false, false, true]);
  });

  it("says that a change goes with a passed event it is only moved with, and uses one it depends on", () => {
    const skip = { ...task("a1", "Standup"), tool: "events_update", arguments: { id: "s1", excluded_dates: ["2026-12-24", "2026-12-25"] } } as AiAction;
    const moved = (id: string, day: string) => ({ ...task(id, "Standup"), tool: "events_create", arguments: { title: "Standup", series_id: "s1", original_date: day } }) as AiAction;
    const past = moved("a2", "2026-12-24");
    const follow = { ...task("a4", "Write it up"), depends_on: ["a2"] } as AiAction;
    expect([...usesTexts([skip, past, moved("a3", "2026-12-25"), follow], [past])]).toEqual([["a1", "Goes with Standup"], ["a3", "Goes with Standup"], ["a4", "Uses Standup"]]);
  });

  it("says why a long set, whose rows are in its sheet, accepts fewer than all", () => {
    const many = Array.from({ length: 11 }, (_, i) => ({ ...task(`a${i}`, `Task ${i}`), depends_on: i === 2 || i === 3 ? ["a1"] : [] }) as AiAction);
    const card = open(many, ["a1"]);
    expect([card.accept().textContent, card.notice()]).toEqual(["Add 8", "Leaves out 1 past event and 2 changes that use it."]);
  });

  it("lists every change to another server on the card, however many", () => {
    const comments = Array.from({ length: 11 }, (_, i) => ({ ...task(`a${i + 1}`, `${i + 1}`), tool: "work__comment", remote: true }) as AiAction);
    expect(open(comments).ticks().length).toBe(11);
  });

  // One new person read "1 people".
  it("counts an extension's records by what they are", () => {
    const words = (summary: string, n: number) => {
      const actions = Array.from({ length: n }, (_, i) => ({ id: `x${i}`, tool: "x_add", summary, arguments: {}, status: "proposed" }) as unknown as AiAction);
      return [countLabel(actions), kindSummary(actions, true)];
    };
    expect(words("People: add “Ben”", 1)).toEqual(["1 person", "Added a person"]);
    expect(words("People: add “Ben”", 8)).toEqual(["8 people", "Added 8 people"]);
    expect(words("People: log interaction “2026-12-18”", 1)).toEqual(["1 interaction", "Logged an interaction"]);
    expect(words("Study: courses add “Biology”", 2)).toEqual(["2 courses", "Added 2 courses"]);
    expect(words("Organisations and places: add “Corner cafe”", 1)).toEqual(["1 record", "Added a record"]);
    expect(words("People: add (end-to-end encrypted record)", 2)).toEqual(["2 people", "Added 2 people"]);
  });

  it("counts a moved date apart from new events, and names it in full in its row", () => {
    const event = (id: string, more = {}) => ({ id, tool: "events_create", summary: "Create event “Swap” at Sun 27 Dec 10:00", arguments: { title: "Swap" }, status: "proposed", ...more }) as unknown as AiAction;
    const move = (id: string) => event(id, { moves: { id: "s", from: "2020-12-20", to: "2020-12-27", title: "Swap" } });
    expect([countLabel([move("a1")]), groupLabel([move("a1"), move("a2")]), groupLabel([move("a1"), event("a2")])]).toEqual(["1 event", "Move 2 events", "2 changes"]);
    expect(kindSummary([move("a1"), move("a2")], true)).toBe("Moved 2 events");
    expect(rowLabel(move("a1"))).toBe("Move “Swap” from Sun 20 Dec 2020 to Sun 27 Dec 2020");
  });

  // It read "People: update interaction “…”".
  it("says an extension's change as a sentence, and keeps a summary it has no words for", () => {
    const text = (summary: string, more = {}) => summaryText({ id: "x", tool: "x_tool", summary, arguments: {}, status: "proposed", ...more } as unknown as AiAction);
    expect(text("People: update interaction “Priya Raman, 22 Dec: date to 21 Dec”")).toBe("Change interaction “Priya Raman, 22 Dec: date to 21 Dec”");
    expect(text("Study: courses add “Biology: an introduction”")).toBe("Add course “Biology: an introduction”");
    for (const kept of ["Organisations and places: update “Corner cafe: phone”", "People: update (end-to-end encrypted record)"]) expect(text(kept)).toBe(kept);
    expect(text("Linear: update issue “Login”", { remote: true })).toBe("Linear: update issue “Login”");
  });

  // An edit of a daily note read only "18 Dec".
  it("says in a daily note's row what changes, and names other rows by their record", () => {
    const row = (tool: string, summary: string) => rowLabel({ id: "x", tool, summary, arguments: {}, status: "proposed" } as unknown as AiAction);
    expect(row("notes_update", "Edit “2026-12-18”: − 1 line")).toMatch(/^Edit “18 Dec[^”]*”: − 1 line$/);
    expect(row("notes_append", "Add to “2026-12-18”")).toMatch(/^Add to “18 Dec[^”]*”$/);
    expect(row("notes_upsert", "Add entries to “2026-12-18”: “Journal”")).toMatch(/^Add entries to “18 Dec[^”]*”: “Journal”$/);
    expect(row("notes_update", "Edit “Trip”: − 1 line")).toBe("Trip");
    expect(row("notes_update", "Edit “Backup 2026-12-18”: − 1 line")).toBe("Backup 2026-12-18");
    expect(row("people_log_interaction", "People: log interaction “2026-12-18”")).toMatch(/^Interaction on 18 Dec/);
  });
});
