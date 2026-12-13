// @vitest-environment jsdom
// A task card dragged from a task view: the workspace takes the drag only
// where the view itself doesn't.
import { describe, it, expect, afterEach } from "vitest";
import { bridgeTaskDrag, TASK_TYPE } from "../src/dnd";

function dragEvent(type: string) {
  const e = new Event(type, { bubbles: true, cancelable: true });
  Object.defineProperty(e, "dataTransfer", { value: { types: [TASK_TYPE], getData: () => "t1" } });
  Object.defineProperty(e, "clientX", { value: 10 });
  Object.defineProperty(e, "clientY", { value: 10 });
  return e;
}

const workspaceDrag = () => document.documentElement.classList.contains("layout-drag");

afterEach(() => {
  document.body.replaceChildren();
  document.dispatchEvent(new Event("dragend"));
  document.documentElement.className = "";
});

describe("task drag bridge", () => {
  it("leaves a drag over a Kanban column to the column, and takes one over the rest of the workspace", () => {
    const root = document.createElement("div");
    const column = document.createElement("section");
    const elsewhere = document.createElement("div");
    column.addEventListener("dragover", (e) => e.preventDefault());
    root.append(column, elsewhere);
    document.body.append(root);
    bridgeTaskDrag(root);

    column.dispatchEvent(dragEvent("dragover"));
    expect(workspaceDrag()).toBe(false);

    elsewhere.dispatchEvent(dragEvent("dragover"));
    expect(workspaceDrag()).toBe(true);

    // Back over the column, the workspace lets go of it.
    column.dispatchEvent(dragEvent("dragover"));
    expect(workspaceDrag()).toBe(false);
  });
});
