// @vitest-environment jsdom
import { describe, it, expect, beforeAll } from "vitest";
import { Store } from "../src/store.js";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { taskEditor } from "../src/screens/task_editor.js";

const wait = (ms) => new Promise((r) => setTimeout(r, ms));

beforeAll(() => {
  // jsdom has no dialog implementation.
  HTMLDialogElement.prototype.showModal = function () { this.open = true; };
  HTMLDialogElement.prototype.close = function () { this.open = false; };
});

async function open(options, serverOptions = {}) {
  const server = fakeServer(serverOptions);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const closed = taskEditor(store, options);
  const dialog = document.querySelector("dialog.task-editor");
  return { server, store, dialog, closed };
}

const type = (input, value) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};

describe("task editor", () => {
  it("fills fields from the parsed title and saves the cleaned title with the placement", async () => {
    const { server, dialog, closed } = await open({ patch: { board_column: 2 } });
    const title = dialog.querySelector("#task-title");
    type(title, "Call mum tomorrow !high #family @ the office");
    await wait(350);
    expect(dialog.querySelector(".save-as").textContent).toBe("Saved as “Call mum”");
    expect(dialog.querySelector("#task-priority").value).toBe("3");
    expect(dialog.querySelector("#task-date").value).toBe("2026-11-04");
    expect(dialog.querySelector("#task-tags").value).toBe("family");
    expect(dialog.querySelector("#task-location").value).toBe("the office");

    dialog.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait(10);
    const post = server.state.requests.find((r) => r.method === "POST" && r.path === "/tasks");
    expect(post.body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04", tags: ["family"], location: "the office", board_column: 2 });
    expect(await closed).toBe(true);
    expect(document.querySelector("dialog.task-editor")).toBeNull();
  });

  it("parses the title before saving when Enter comes inside the debounce", async () => {
    const { server, dialog, closed } = await open({});
    type(dialog.querySelector("#task-title"), "Call mum tomorrow !high");
    dialog.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await closed;
    const post = server.state.requests.find((r) => r.method === "POST" && r.path === "/tasks");
    expect(post.body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04" });
  });

  it("keeps a field the person set by hand when the title parses later", async () => {
    const { dialog } = await open({ patch: {} });
    type(dialog.querySelector("#task-priority"), "1");
    type(dialog.querySelector("#task-title"), "Plan !high");
    await wait(350);
    expect(dialog.querySelector("#task-priority").value).toBe("1");
    expect(dialog.querySelector(".save-as").textContent).toBe("Saved as “Plan”");
    dialog.querySelector("button.btn-quiet:last-of-type, button.btn-quiet").click();
  });

  it("edits an existing task with its subtasks", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"], notes: "Light", priority: 2, location: "home" },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }
    ];
    const { server, dialog, store } = await open({ id: "t1" }, { tasks });
    await wait(10);
    expect(dialog.querySelector("#task-title").value).toBe("Pack");
    expect(dialog.querySelector("#task-tags").value).toBe("trip");
    expect(dialog.querySelector("#task-location").value).toBe("home");
    expect([...dialog.querySelectorAll(".subtasks li span")].map((n) => n.textContent)).toEqual(["Socks"]);

    const add = dialog.querySelector("#task-subtask");
    add.value = "Charger";
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true }));
    await wait(10);
    expect([...dialog.querySelectorAll(".subtasks li span")].map((n) => n.textContent)).toEqual(["Socks", "Charger"]);
    expect(store.tasks.has("t3")).toBe(false);

    type(dialog.querySelector("#task-notes"), "Light and warm");
    dialog.querySelector("form").dispatchEvent(new Event("submit", { cancelable: true }));
    await wait(10);
    const patch = server.state.requests.find((r) => r.method === "PATCH" && r.path === "/tasks/t1");
    expect(patch.body).toMatchObject({ title: "Pack", notes: "Light and warm", priority: 2, tags: ["trip"] });
  });
});
