// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { inboxScreen } from "../src/screens/inbox";
import { projectsScreen } from "../src/screens/projects";
import { tagScreen } from "../src/screens/tag";
import { captureDialog } from "../src/screens/tasks";
import type { Nav, Screen } from "../src/screens/shell";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
const titles = (root: ParentNode) => [...root.querySelectorAll(".task .title")].map((t) => t.textContent);
// The fake server's workspace date is 2026-11-03.
const at = (day: number, hour = 9) => new Date(2026, 10, day, hour).toISOString();

let screen: Screen | null = null;
afterEach(() => {
  screen?.dispose?.();
  screen = null;
  document.body.innerHTML = "";
});

async function storeWith(options: Record<string, unknown>, fetch?: (server: ReturnType<typeof fakeServer>) => typeof server.fetch) {
  const server = fakeServer(options);
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch ? fetch(server) : server.fetch });
  await store.refresh();
  return { store, server };
}

function show(made: Screen) {
  screen = made;
  document.body.append(made.el);
  return made.el;
}

describe("inbox screen", () => {
  it("lists open inbox tasks by due date, marks overdue ones, and reopens a task done today", async () => {
    const { store } = await storeWith({
      tasks: [
        { id: "a", title: "Undated", status: "inbox", position: 1, tags: [] },
        { id: "b", title: "Later", status: "inbox", position: 2, due_on: "2026-11-05", tags: [] },
        { id: "c", title: "Late", status: "inbox", position: 3, due_on: "2026-11-01", tags: [] },
        { id: "d", title: "Filed", status: "done", position: 4, completed_at: at(3), tags: [] },
        { id: "e", title: "Old", status: "done", position: 5, completed_at: at(2), tags: [] },
        { id: "f", title: "Step", status: "inbox", position: 6, parent_id: "a", tags: [] },
        { id: "g", title: "Booked", status: "planned", position: 7, scheduled_at: at(3, 14), tags: [] }
      ]
    });
    const el = show(inboxScreen(store, { capture: vi.fn() } as unknown as Nav));
    await wait();

    const done = el.querySelector(".section")!;
    expect(done.querySelector("h2")!.textContent).toBe("Done today 1");
    expect(titles(done)).toEqual(["Filed"]);
    done.remove();
    expect(titles(el)).toEqual(["Late", "Later", "Undated"]);
    expect(el.querySelector(".task.overdue .title")!.textContent).toBe("Late");

    el.append(done);
    done.querySelector<HTMLButtonElement>(".check-btn")!.click();
    await wait();
    expect(store.tasks.get("d")!.status).toBe("inbox");
    expect(el.querySelector(".section")).toBeNull();
    expect(titles(el)).toContain("Filed");
  });

  it("offers Undo after a task is checked off, which reopens it", async () => {
    const { store } = await storeWith({ tasks: [{ id: "a", title: "Undated", status: "inbox", position: 1, tags: [] }] });
    const el = show(inboxScreen(store, { capture: vi.fn() } as unknown as Nav));
    await wait();
    el.querySelector<HTMLButtonElement>(".check-btn")!.click();
    await wait();
    expect(store.tasks.get("a")!.status).toBe("done");
    button(document.getElementById("note")!, "Undo").click();
    await wait();
    expect(store.tasks.get("a")!.status).toBe("inbox");
  });

  it("offers Capture when the inbox is empty", async () => {
    const { store } = await storeWith({ tasks: [] });
    const capture = vi.fn();
    const el = show(inboxScreen(store, { capture } as unknown as Nav));
    await wait();
    expect(el.querySelector(".empty")!.textContent).toContain("Nothing in the inbox");
    button(el.querySelector(".empty")!, "Quick add").click();
    expect(capture).toHaveBeenCalled();
  });
});

describe("projects screen", () => {
  const projects = [
    { id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null },
    { id: "pr2", name: "Garden", color: "green", position: 1, archived_at: "2026-11-01T10:00:00Z" }
  ];
  const tasks = [
    { id: "t1", title: "Write report", status: "inbox", position: 2, project_id: "pr1", tags: [] },
    { id: "t2", title: "Send invoice", status: "done", position: 1, project_id: "pr1", completed_at: at(2), tags: [] },
    { id: "t3", title: "Call client", status: "inbox", position: 3, project_id: "pr1", due_on: "2026-11-04", tags: [] },
    { id: "t4", title: "Draft", status: "inbox", position: 4, project_id: "pr1", parent_id: "t1", tags: [] }
  ];

  it("shows each project's progress and restores an archived one", async () => {
    const { store } = await storeWith({ projects, tasks });
    const el = show(projectsScreen(store, { go: vi.fn() } as unknown as Nav));
    await wait();

    const card = el.querySelector(".project-card")!;
    expect(card.querySelector("a")!.getAttribute("href")).toBe("#/project/pr1");
    expect(card.querySelector(".count")!.textContent).toBe("2");
    expect(card.querySelector(".project-progress span")!.textContent).toBe("1 of 3 done");
    expect(el.querySelector(".section .project-row .name")!.textContent).toBe("Garden");

    button(el.querySelector(".section")!, "Restore").click();
    await wait();
    expect([...el.querySelectorAll(".project-card h2")].map((h) => h.textContent)).toEqual(["Work", "Garden"]);
    expect(el.querySelector(".project-card:last-child .project-progress span")!.textContent).toBe("No tasks");
    expect(el.querySelector(".section")).toBeNull();
  });

  it("lists one project's open tasks by due date, then its done tasks", async () => {
    const { store } = await storeWith({ projects, tasks });
    const newTask = vi.fn();
    const el = show(projectsScreen(store, { go: vi.fn(), newTask } as unknown as Nav, "pr1"));
    await wait();

    expect(el.querySelector("h1")!.textContent).toBe("Work");
    const done = el.querySelector(".section")!;
    expect(titles(done)).toEqual(["Send invoice"]);
    done.remove();
    expect(titles(el)).toEqual(["Call client", "Write report"]);
  });

  it("says when the project was deleted", async () => {
    const { store } = await storeWith({ projects, tasks });
    const el = show(projectsScreen(store, {} as Nav, "gone"));
    await wait();
    expect(el.querySelector(".empty")!.textContent).toBe("This project was deleted.");
  });
});

describe("tag screen", () => {
  // The fake server has no tag routes; these answer for #home.
  function withTags(server: ReturnType<typeof fakeServer>) {
    const tag = { id: "tg1", name: "home", color: "gray", uses: 2 };
    return async (url: string, init: RequestInit = {}) => {
      const path = new URL(url).pathname.replace(/^\/api\/v1/, "");
      if (!path.startsWith("/settings/tags")) return server.fetch(url, init);
      server.state.requests.push({ method: init.method || "GET", path, query: "", body: init.body ? JSON.parse(String(init.body)) : {}, headers: init.headers ?? {} });
      const json = (body: unknown) => new Response(JSON.stringify(body), { headers: { "Content-Type": "application/json" } });
      if (init.method === "PATCH") return json({ ...tag, ...JSON.parse(String(init.body)) });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return json([tag]);
    };
  }
  const tasks = [
    { id: "t1", title: "Fix tap", status: "inbox", position: 1, tags: ["home"] },
    { id: "t2", title: "Paint", status: "inbox", position: 2, tags: ["home"] }
  ];
  const sent = (server: ReturnType<typeof fakeServer>, method: string) =>
    server.state.requests.filter((r: { method: string; path: string }) => r.method === method && r.path === "/settings/tags/tg1");

  it("renames the tag and moves to its new name", async () => {
    const { store, server } = await storeWith({ tasks }, withTags);
    const nav = { replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const el = show(tagScreen(store, nav, "home"));
    await wait();

    const name = el.querySelector<HTMLInputElement>(".tag-edit input")!;
    expect(el.querySelector(".tag-edit .hint")!.textContent).toBe("2 uses");
    name.value = "house";
    name.dispatchEvent(new Event("change"));
    await wait();
    expect(sent(server, "PATCH").map((r: { body: unknown }) => r.body)).toEqual([{ name: "house" }]);
    expect(nav.replace).toHaveBeenCalledWith("tag/house");
  });

  it("deletes the tag only once the confirm is accepted", async () => {
    const { store, server } = await storeWith({ tasks }, withTags);
    const nav = { replace: vi.fn(), go: vi.fn() } as unknown as Nav;
    const el = show(tagScreen(store, nav, "home"));
    await wait();

    button(el, "Delete tag").click();
    await wait(0);
    let ask = document.querySelector<HTMLElement>(".confirm")!;
    expect(ask.textContent).toContain("Delete #home from 2 items?");
    button(ask, "Cancel").click();
    await wait();
    expect(sent(server, "DELETE")).toEqual([]);

    button(el, "Delete tag").click();
    await wait(0);
    ask = document.querySelector<HTMLElement>(".confirm")!;
    button(ask, "Delete").click();
    await wait();
    expect(sent(server, "DELETE").length).toBe(1);
    expect(nav.go).toHaveBeenCalledWith("today");
  });
});

describe("quick capture", () => {
  it("previews what a line saves as once typing pauses", async () => {
    const { store, server } = await storeWith({});
    captureDialog(store);
    await wait();
    const text = document.querySelector<HTMLTextAreaElement>(".capture textarea")!;
    const preview = () => document.querySelector(".capture .preview")!.textContent;
    const parses = () => server.state.requests.filter((r: { path: string }) => r.path === "/parse").length;
    for (const value of ["Call", "Call mum", "Call mum tomorrow #home"]) {
      text.value = value;
      text.dispatchEvent(new InputEvent("input", { bubbles: true }));
      await wait(50);
    }
    expect(parses()).toBe(0);
    await wait(350);
    expect(parses()).toBe(1);
    expect(preview()).toBe("Saved as “Call mum” · due tomorrow · #home");

    text.value = "Buy milk";
    text.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(preview()).toBe("");
    await wait(350);
    // The server read nothing from it.
    expect(preview()).toBe("");
  });
});
