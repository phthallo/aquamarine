import { describe, it, expect, vi } from "vitest";
import { deleteNote, note, redoLast, undoLast, undoNote } from "../src/notify";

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

  it("keeps a note shown while the tab is hidden, and hides it after its time once the tab shows", () => {
    vi.useFakeTimers();
    const hidden = vi.spyOn(document, "hidden", "get").mockReturnValue(true);
    try {
      note("Saved");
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
});
