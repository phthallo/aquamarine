// @vitest-environment jsdom
import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { taskEditor, type TaskEditorOptions } from "../src/screens/task_editor";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function open(options: TaskEditorOptions, serverOptions = {}) {
  const server = fakeServer(serverOptions);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const closed = taskEditor(store, options);
  await wait(0);
  const dialog = document.querySelector<HTMLElement>(".task-editor")!;
  return { server, store, dialog, closed };
}

const q = <T extends HTMLElement = HTMLInputElement>(node: Element, selector: string) => node.querySelector<T>(selector)!;
const type = (input: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string) => {
  input.value = value;
  input.dispatchEvent(new Event("input", { bubbles: true }));
};
const submit = (dialog: HTMLElement) => q(dialog, "form").dispatchEvent(new Event("submit", { cancelable: true }));
const button = (root: Element, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
type Request = { method: string; path: string; body: Record<string, unknown> };
const request = (server: { state: { requests: Request[] } }, method: string, path: string) =>
  server.state.requests.find((r) => r.method === method && r.path === path)!;

describe("task editor", () => {
  it("fills fields from the parsed title and saves the cleaned title with the placement", async () => {
    const { server, dialog, closed } = await open({ patch: { board_column: 2 } });
    type(q(dialog, "#task-title"), "Call mum tomorrow !high #family @ the office");
    await wait(350);
    expect(q(dialog, ".save-as").textContent).toBe("Saved as “Call mum”");
    expect(q(dialog, "#task-priority").value).toBe("3");
    expect(q(dialog, "#task-date").value).toBe("2026-11-04");
    expect([...dialog.querySelectorAll("#task-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["family"]);
    expect(q(dialog, "#task-location").value).toBe("the office");

    submit(dialog);
    await wait(10);
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04", tags: ["family"], location: "the office", board_column: 2 });
    expect(await closed).toBe(true);
    expect(document.querySelector(".task-editor")).toBeNull();
  });

  it("parses the title before saving when Enter comes inside the debounce", async () => {
    const { server, dialog, closed } = await open({});
    type(q(dialog, "#task-title"), "Call mum tomorrow !high");
    submit(dialog);
    await closed;
    expect(request(server, "POST", "/tasks").body).toMatchObject({ title: "Call mum", priority: 3, due_on: "2026-11-04" });
  });

  it("keeps a field the person set by hand when the title parses later", async () => {
    const { dialog, closed } = await open({ patch: {} });
    type(q(dialog, "#task-priority"), "1");
    type(q(dialog, "#task-title"), "Plan !high");
    await wait(350);
    expect(q(dialog, "#task-priority").value).toBe("1");
    expect(q(dialog, ".save-as").textContent).toBe("Saved as “Plan”");
    button(dialog, "Close").click();
    expect(await closed).toBeNull();
  });

  it("makes the page picked with New only when the task saves", async () => {
    const first = await open({});
    const pages = () => first.store.pages.size;
    const before = pages();
    type(q(first.dialog, "#task-title"), "Read the lease");
    button(first.dialog, "New").click();
    button(first.dialog, "Close").click();
    expect(await first.closed).toBeNull();
    expect(pages()).toBe(before);

    const closed = taskEditor(first.store, {});
    await wait(0);
    const dialog = document.querySelector<HTMLElement>(".task-editor")!;
    type(q(dialog, "#task-title"), "Read the lease");
    button(dialog, "New").click();
    submit(dialog);
    expect(await closed).toBe(true);
    const page = [...first.store.pages.values()].find((p) => p.title === "Read the lease")!;
    expect(pages()).toBe(before + 1);
    expect([...first.store.tasks.values()].find((t) => t.title === "Read the lease")!.page_id).toBe(page.id);
  });

  it("edits an existing task with its subtasks", async () => {
    const tasks = [
      { id: "t1", title: "Pack", status: "inbox", position: 1, tags: ["trip"], notes: "Light", priority: 2, location: "home" },
      { id: "t2", title: "Socks", status: "inbox", position: 2, tags: [], parent_id: "t1" }
    ];
    const { server, dialog, store } = await open({ id: "t1" }, { tasks });
    await wait(10);
    expect(q(dialog, "#task-title").value).toBe("Pack");
    expect([...dialog.querySelectorAll("#task-tags-field .chip > span")].map((c) => c.textContent)).toEqual(["trip"]);
    expect(q(dialog, "#task-location").value).toBe("home");
    const names = () => [...dialog.querySelectorAll(".subtasks li span")].map((n) => n.textContent);
    expect(names()).toEqual(["Socks"]);

    const add = q(dialog, "#task-subtask");
    type(add, "Charger");
    add.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
    await wait(10);
    expect(names()).toEqual(["Socks", "Charger"]);
    expect([...store.tasks.values()].some((t) => t.title === "Charger")).toBe(false);

    type(q(dialog, "#task-notes"), "Light and warm");
    submit(dialog);
    await wait(10);
    expect(request(server, "PATCH", "/tasks/t1").body).toMatchObject({ title: "Pack", notes: "Light and warm", priority: 2, tags: ["trip"] });
  });

  it("asks before deleting and resolves once the task is gone", async () => {
    const tasks = [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [] }];
    const { dialog, store, closed } = await open({ id: "t1" }, { tasks });
    button(dialog, "Delete").click();
    await wait(0);
    const ask = document.querySelector<HTMLElement>(".confirm")!;
    expect(ask.textContent).toContain("Delete “Pack”?");
    button(ask, "Delete").click();
    expect(await closed).toBe(true);
    expect(store.tasks.has("t1")).toBe(false);
  });
});
