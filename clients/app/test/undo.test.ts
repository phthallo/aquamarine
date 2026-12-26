import { describe, it, expect, onTestFinished, vi } from "vitest";
import { changesAt, deleteNote, finishTask, notice, redoLast, undoLast, undoIn, undoNote, undoWindow } from "../src/notify";
import type { Store } from "../src/store";
import type { Task } from "../src/types";

const shown = () => document.getElementById("note")!.firstChild!.textContent;

describe("undo list", () => {
  it("undoes and redoes changes newest first and says which one", async () => {
    let done: string[] = [];
    undoNote("Task done", () => { done = done.filter((x) => x !== "task"); }, () => { done.push("task"); });
    done.push("task");
    undoNote("Archived Plans", () => { done = done.filter((x) => x !== "page"); }, () => { done.push("page"); });
    done.push("page");

    await undoLast();
    expect(shown()).toBe("Undone: Archived Plans");
    expect(done).toEqual(["task"]);
    await undoLast();
    expect(shown()).toBe("Undone: Task done");
    expect(done).toEqual([]);
    await redoLast();
    expect(shown()).toBe("Redone: Task done");
    expect(done).toEqual(["task"]);
  });

  it("keeps a change whose undo failed, and a new change clears what could be redone", async () => {
    let fail = true;
    undoNote("Moved to Someday", () => { if (fail) throw new Error("offline"); });
    await undoLast();
    expect(shown()).toBe("offline");
    fail = false;
    await undoLast();
    expect(shown()).toBe("Undone: Moved to Someday");

    undoNote("Card removed", () => {}, () => {});
    await undoLast();
    undoNote("Added to the timeline", () => {});
    await redoLast();
    expect(shown()).toBe("Nothing to redo");
  });

  it("redoes nothing past a change that can't be redone, as the later ones were made to what it added", async () => {
    const renamed = vi.fn();
    undoNote("Added event Dentist", () => {});
    undoNote("Renamed Dentist", () => {}, renamed);
    await undoLast();
    await undoLast();
    await redoLast();
    expect(shown()).toBe("Nothing to redo");
    expect(renamed).not.toHaveBeenCalled();
  });

  it("undoes the change on the notice once, though the key is pressed again while that undo runs", async () => {
    let finish!: () => void;
    const undo = vi.fn(() => new Promise<void>((done) => (finish = done)));
    undoNote("Name removed", undo);
    const dialog = document.createElement("div");
    expect([undoIn(dialog), undoIn(dialog)]).toEqual([true, false]);
    finish();
    await vi.waitFor(() => expect(shown()).toBe("Undone: Name removed"));
    expect(undo).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["the Undo button", () => document.querySelector<HTMLButtonElement>("#note button")!.click()],
    ["Undo in a dialog", () => { undoIn(document.createElement("div")); }]
  ])("offers Redo in the note where %s was used, and leaves a failed undo with the screen the change was made on", async (_case, undo) => {
    let route = "tasks/list";
    let fail = true;
    changesAt(() => route);
    onTestFinished(() => changesAt(() => ""));
    const inNote = (r: string) => r === "page/p1";
    undoNote("Moved Plan", () => { if (fail) throw new Error("offline"); }, () => {});
    route = "page/p1";
    undo();
    await vi.waitFor(() => expect(shown()).toBe("offline"));
    expect(await undoLast(inNote)).toBe(false);

    fail = false;
    undoNote("Moved Pack", () => {}, () => {});
    route = "page/p2";
    undo();
    await vi.waitFor(() => expect(shown()).toBe("Undone: Moved Pack"));
    expect(await redoLast(inNote)).toBe(false);
    expect(await redoLast((r) => r === "page/p2")).toBe(true);
  });

  it("drops a change from the list once its undo window ends, so Undo reaches the one before", async () => {
    let undone = "";
    undoNote("Moved Plan", () => { undone = "move"; });
    let close!: () => void;
    undoNote("Deleted Pack", () => { undone = "delete"; }, undefined, new Promise<void>((done) => (close = done)));
    close();
    await new Promise((r) => setTimeout(r, 0));
    await undoLast();
    expect(undone).toBe("move");
    expect(shown()).toBe("Undone: Moved Plan");
  });

  it("hides a delete's Undo note once the delete is sent, and its button never undoes an older change", async () => {
    let undone = "";
    undoNote("Moved Plan", () => { undone = "move"; });
    let close!: () => void;
    deleteNote("Deleted Pack", { undo: () => { undone = "delete"; }, settled: new Promise<void>((done) => (close = done)) });
    const button = document.querySelector<HTMLButtonElement>("#note button")!;
    close();
    await new Promise((r) => setTimeout(r, 0));
    expect(document.getElementById("note")!.hidden).toBe(true);
    button.click();
    await new Promise((r) => setTimeout(r, 0));
    expect(undone).toBe("");
    expect(shown()).toBe("It was already deleted, so it can't be brought back.");
  });

  it.each([
    ["the pointer is over it", "pointerenter", "pointerleave"],
    ["focus is in it", "focusin", "focusout"]
  ])("holds an Undo note and its delete while %s, and runs on for the time left after", async (_case, enter, leave) => {
    vi.useFakeTimers();
    try {
      let sent = false;
      const settled = undoWindow();
      void settled.then(() => { sent = true; });
      deleteNote("Deleted Pack", { undo: () => {}, settled });
      const el = document.getElementById("note")!;
      await vi.advanceTimersByTimeAsync(5000);
      el.dispatchEvent(new Event(enter));
      await vi.advanceTimersByTimeAsync(20000);
      expect([el.hidden, sent]).toEqual([false, false]);

      el.dispatchEvent(new Event(leave));
      await vi.advanceTimersByTimeAsync(2900);
      expect([el.hidden, sent]).toEqual([false, false]);
      await vi.advanceTimersByTimeAsync(200);
      expect(el.hidden).toBe(true);
      await vi.advanceTimersByTimeAsync(2000);
      expect(sent).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  // Each case: the time from the start of a hover until the shown delete is sent.
  it.each([
    // The shown delete has 8 seconds left when the hover starts.
    ["the window loses focus", () => { window.dispatchEvent(new Event("blur")); }, 8000],
    ["another note replaces it", () => { notice({ text: "Saved" }); }, 8000],
    ["the pointer rests on it for good", () => {}, 30000 + 8000]
  ])("lets the shown delete run on when %s, and never holds another note's delete", async (_case, end, sentAfter) => {
    vi.useFakeTimers();
    try {
      const sent: string[] = [];
      const first = undoWindow();
      void first.then(() => sent.push("first"));
      deleteNote("Deleted Pack", { undo: () => {}, settled: first });
      await vi.advanceTimersByTimeAsync(3000);
      const second = undoWindow();
      void second.then(() => sent.push("second"));
      deleteNote("Deleted Plan", { undo: () => {}, settled: second });
      await vi.advanceTimersByTimeAsync(2000);
      const el = document.getElementById("note")!;
      el.dispatchEvent(new Event("pointerenter"));
      end();
      // The first delete is not the one shown: it is sent at its own time.
      await vi.advanceTimersByTimeAsync(5000);
      expect(sent).toEqual(["first"]);
      await vi.advanceTimersByTimeAsync(sentAfter - 5000 - 100);
      expect(sent).toEqual(["first"]);
      await vi.advanceTimersByTimeAsync(200);
      expect(sent).toEqual(["first", "second"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("does not hold a delete whose window no note showed when a later Undo note is hovered", async () => {
    vi.useFakeTimers();
    try {
      let sent = false;
      void undoWindow().then(() => { sent = true; });
      await vi.advanceTimersByTimeAsync(1000);
      undoNote("Task done", () => {});
      document.getElementById("note")!.dispatchEvent(new Event("pointerenter"));
      await vi.advanceTimersByTimeAsync(9100);
      expect(sent).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("keeps a note shown while the tab is hidden, and hides it after its time once the tab shows", () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      notice({ text: "Saved" });
      vi.advanceTimersByTime(60000);
      expect(document.getElementById("note")!.hidden).toBe(false);

      hidden.mockReturnValue(false);
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(2000);
      expect(document.getElementById("note")!.hidden).toBe(false);
      vi.advanceTimersByTime(1000);
      expect(document.getElementById("note")!.hidden).toBe(true);
    } finally {
      hidden.mockRestore();
      vi.useRealTimers();
    }
  });

  it("closes a note with a button without running its action", () => {
    let ran = false;
    let done = 0;
    notice({ text: "Moved Plan", action: { label: "Undo", run: () => { ran = true; } }, onDone: () => { done += 1; } });
    document.querySelector<HTMLButtonElement>('#note button[aria-label="Dismiss"]')!.click();
    expect(document.getElementById("note")!.hidden).toBe(true);
    expect(ran).toBe(false);
    expect(done).toBe(1);
  });

  it("keeps a note that stays until it is hidden, and its hide leaves a later note up", () => {
    vi.useFakeTimers();
    try {
      const hide = notice({ text: "Send crash reports?", action: { label: "Open settings", run: () => {} }, stay: true });
      vi.advanceTimersByTime(60000);
      document.dispatchEvent(new Event("visibilitychange"));
      vi.advanceTimersByTime(60000);
      expect(document.getElementById("note")!.hidden).toBe(false);

      notice({ text: "Saved" });
      hide();
      expect(shown()).toBe("Saved");
      expect(document.getElementById("note")!.hidden).toBe(false);

      const hideNext = notice({ text: "Send crash reports?", action: { label: "Open settings", run: () => {} }, stay: true });
      hideNext();
      expect(document.getElementById("note")!.hidden).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });

  it("merges done notices of one kind within 2 seconds into one whose Undo all undoes each, and starts over after", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const open = new Set(["a", "b", "c", "d"]);
      const done = (id: string) => notice({ text: "Task done", undo: { run: () => open.add(id), redo: () => open.delete(id) }, merge: { key: "task.done", text: (n) => `${n} tasks done` } });
      for (const id of ["a", "b", "c"]) { open.delete(id); done(id); vi.advanceTimersByTime(1500); }
      expect(shown()).toBe("3 tasks done");
      expect(document.querySelector("#note button")!.textContent).toBe("Undo all");

      vi.advanceTimersByTime(1000);
      open.delete("d");
      done("d");
      expect(shown()).toBe("Task done");

      await undoLast();
      expect(open).toEqual(new Set(["d"]));
      await undoLast();
      expect(shown()).toBe("Undone: 3 tasks done");
      expect(open).toEqual(new Set(["a", "b", "c", "d"]));
      await redoLast();
      expect(open).toEqual(new Set(["d"]));
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("finishing a blocked task", () => {
  it("names what blocks it and completes only on Done anyway; a done blocker no longer blocks", async () => {
    const tasks = new Map<string, Task>([
      ["a", { id: "a", title: "Book the venue", status: "inbox", tags: [] }],
      ["b", { id: "b", title: "Send invitations", status: "inbox", tags: [], blocked_by: ["a", "gone"] }]
    ]);
    const completed: string[] = [];
    const store = { tasks, knownTask: (id: string) => tasks.get(id), serverId: (id: string) => id, completeTask: async (id: string) => { completed.push(id); }, reopenTask: async () => {} } as unknown as Store;
    expect(await finishTask(store, "b")).toBe(false);
    expect(completed).toEqual([]);
    expect(shown()).toBe("Blocked by Book the venue");
    document.querySelector<HTMLButtonElement>("#note button:not([aria-label])")!.click();
    await vi.waitFor(() => expect(completed).toEqual(["b"]));

    tasks.set("a", { ...tasks.get("a")!, status: "done" });
    expect(await finishTask(store, "b")).toBe(true);
    expect(completed).toEqual(["b", "b"]);
  });
});
