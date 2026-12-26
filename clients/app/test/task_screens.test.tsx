// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach, beforeAll } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { screenFor } from "../src/screens/routes";
import { tagScreen } from "../src/screens/tag";
import { projectEditor } from "../src/screens/projects";
import type { Nav, Screen } from "../src/screens/shell";
import { knownTags } from "../src/screens/shared_fields";
import { preload } from "./preload";

const wait = (ms = 10) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent?.trim() === label)!;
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

// A screen loads after it is made, and its element then takes the place of
// a placeholder, so tests read the page around it.
function show(made: Screen) {
  screen = made;
  document.body.append(made.el);
  return document.body;
}

beforeAll(() => preload("screens/views", "screens/tag"));

describe("the unscheduled and project addresses", () => {
  const nav = { task() {}, newTask() {}, capture() {}, replace() {}, page() {} } as unknown as Nav;
  const cards = (root: ParentNode) => [...root.querySelectorAll(".vcard .vtitle")].map((t) => t.textContent);

  it("shows every open task after the project it was filtered to is deleted", async () => {
    const { store } = await storeWith({
      projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }],
      tasks: [
        { id: "a", title: "Undated", status: "inbox", position: 1, tags: [] },
        { id: "c", title: "Write report", status: "inbox", position: 2, project_id: "pr1", tags: [] }
      ]
    });
    const el = show(screenFor(store, nav, "project/pr1"));
    await wait();
    el.querySelector('.view-tabs [role=tab][aria-selected="true"]')!.dispatchEvent(new MouseEvent("dblclick", { bubbles: true }));
    await wait();
    button(document.querySelector(".project-editor")!, "Delete").click();
    await wait(30);
    expect(el.querySelector('.view-tabs [role=tab][aria-selected="true"]')!.textContent).toBe("All");
    expect(cards(el)).toEqual(["Undated", "Write report"]);
  });

  it("plans only the tasks the filter shows", async () => {
    const { store, server } = await storeWith({
      projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }],
      tasks: [
        { id: "a", title: "Undated", status: "inbox", position: 1, tags: [] },
        { id: "c", title: "Write report", status: "inbox", position: 2, project_id: "pr1", tags: [] }
      ]
    });
    const el = show(screenFor(store, nav, "project/pr1"));
    await wait();
    button(el, "Autoplan").click();
    // The sheet's modules load on the first click, before the request.
    const sent = await vi.waitFor(() => server.state.requests.find((r: { path: string }) => r.path === "/tasks/autoplan") ?? Promise.reject(new Error("no request")));
    expect(sent.body).toMatchObject({ preview: true, task_ids: ["c"] });
    const sheet = await vi.waitFor(() => document.querySelector(".autoplan-sheet") ?? Promise.reject(new Error("no sheet")));
    button(sheet, "Dismiss").click();
  });

  it("offers Undo after a task is checked off, which reopens it", async () => {
    const { store } = await storeWith({ tasks: [{ id: "a", title: "Undated", status: "inbox", position: 1, tags: [] }] });
    const el = show(screenFor(store, nav, "inbox"));
    await wait();
    el.querySelector<HTMLButtonElement>(".check-btn")!.click();
    await wait();
    expect(store.tasks.get("a")!.status).toBe("done");
    button(document.getElementById("note")!, "Undo").click();
    await wait();
    expect(store.tasks.get("a")!.status).toBe("inbox");
  });

  it("restores an archived project from the menu", async () => {
    const { store } = await storeWith({
      projects: [
        { id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null },
        { id: "pr2", name: "Garden", color: "green", position: 1, archived_at: "2026-11-01T10:00:00Z" }
      ]
    });
    const el = show(screenFor(store, nav, "projects"));
    await wait();
    const more = el.querySelector<HTMLElement>('[aria-label="More actions"]')!;
    more.focus();
    more.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await wait();
    const item = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === "Archived projects")!;
    item.focus();
    item.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".project-editor")).not.toBeNull());
    await wait();
    button(document.querySelector(".project-editor")!, "Restore").click();
    await wait();
    expect([...el.querySelectorAll('.view-tabs [role=tab]')].map((c) => c.querySelector(".tab-label")!.textContent)).toEqual(["All", "Unscheduled", "Work", "Garden"]);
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
    const el = show(tagScreen(store, nav, "home", { main: true }));
    await wait();

    const name = el.querySelector<HTMLInputElement>(".tag-edit input")!;
    name.value = "house";
    name.dispatchEvent(new Event("change"));
    await wait();
    expect(sent(server, "PATCH").map((r: { body: unknown }) => r.body)).toEqual([{ name: "house" }]);
    expect(nav.replace).toHaveBeenCalledWith("tag/house");
  });

  it("deletes the tag only once the confirm is accepted and its Undo window has passed", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout"], shouldAdvanceTime: true });
    try {
      const { store, server } = await storeWith({ tasks }, withTags);
      const nav = { replace: vi.fn(), go: vi.fn() } as unknown as Nav;
      const el = show(tagScreen(store, nav, "home"));
      await wait();
      const accept = async () => {
        button(el, "Delete tag").click();
        await wait(0);
        button(document.querySelector<HTMLElement>(".confirm")!, "Delete").click();
        await wait();
      };

      button(el, "Delete tag").click();
      await wait(0);
      const ask = document.querySelector<HTMLElement>(".confirm")!;
      expect(ask.textContent).toContain("Delete #home from 2 items?");
      button(ask, "Cancel").click();
      await wait();
      expect(sent(server, "DELETE")).toEqual([]);

      await accept();
      expect(nav.go).toHaveBeenCalledWith("today");
      button(document.getElementById("note")!, "Undo").click();
      await vi.advanceTimersByTimeAsync(15_000);
      expect(sent(server, "DELETE")).toEqual([]);

      await accept();
      expect(sent(server, "DELETE")).toEqual([]);
      expect(knownTags(store)).toEqual([]);
      await vi.advanceTimersByTimeAsync(15_000);
      await wait();
      expect(sent(server, "DELETE").length).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });

  // Each case: the delete's answer, the note after it, and the tags left.
  it.each([
    [500, "#home wasn't deleted: The server had a problem.", ["home"]],
    // Another device deleted it first.
    [404, "", []]
  ])("sends a held tag delete once when the page closes, and on a %i says %j and leaves %j", async (status, told, left) => {
    const { store, server } = await storeWith({ tasks }, (server) => {
      const answer = withTags(server);
      return (async (url: string, init: RequestInit = {}) => {
        const answered = await answer(url, init);
        if (init.method !== "DELETE") return answered;
        // The tag is gone from the items either way once the server answers.
        if (status === 404) for (const t of server.state.tasks) t.tags = [];
        return new Response(JSON.stringify({ error: status === 404 ? "Not found" : "The server had a problem." }), { status });
      }) as typeof server.fetch;
    });
    const tag = { id: "tg1", name: "home" };
    const first = store.holdTagDelete(tag, new Promise(() => {}));
    expect(store.holdTagDelete(tag, new Promise(() => {}))).toBe(first);
    expect(knownTags(store)).toEqual([]);

    await store.saveNow(true);
    await wait(50);
    expect(sent(server, "DELETE").length).toBe(1);
    const shown = document.getElementById("note")?.hidden === false ? document.getElementById("note")!.textContent! : "";
    if (told) expect(shown).toContain(told);
    else expect(shown).not.toContain("wasn't deleted");
    expect(knownTags(store)).toEqual(left);
  });

  it("refuses to rename a tag whose delete is held, and sends nothing", async () => {
    const { store, server } = await storeWith({ tasks }, withTags);
    store.holdTagDelete({ id: "tg1", name: "home" }, new Promise(() => {}));
    await expect(store.renameTag({ id: "tg1", name: "home" }, "house")).rejects.toThrow("#home was deleted. Undo the delete to rename it.");
    expect(sent(server, "PATCH")).toEqual([]);
  });
});

describe("project form", () => {
  it("archives a project with Undo, which restores the same project", async () => {
    const { store, server } = await storeWith({ projects: [{ id: "pr1", name: "Work", color: "blue", position: 0, archived_at: null }] });
    const closed = projectEditor(store, "pr1");
    await wait(0);
    button(document.querySelector(".project-editor")!, "Archive").click();
    expect(await closed).toBeNull();
    expect(document.getElementById("note")!.textContent).toContain("Archived Work");
    expect(store.projects.get("pr1")!.archived_at).not.toBeNull();

    button(document.getElementById("note")!, "Undo").click();
    await vi.waitFor(() => expect(store.projects.get("pr1")!.archived_at).toBeNull());
    await store.flush();
    expect(server.state.projects[0].archived_at).toBeNull();
  });

  const withNames = async (other_names: string[]) => {
    const made = await storeWith({ projects: [{ id: "pr1", name: "Home", color: "blue", position: 0, archived_at: null, other_names }] });
    const closed = projectEditor(made.store, "pr1");
    await wait(0);
    const dialog = document.querySelector<HTMLElement>(".project-editor")!;
    const fields = () => [...dialog.querySelectorAll<HTMLInputElement>('[aria-label="Other name"]')];
    const type = (field: HTMLInputElement, text: string) => { field.value = text; field.dispatchEvent(new Event("input", { bubbles: true })); };
    const save = async () => {
      dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
      expect(await closed).toBe("pr1");
      await made.store.flush();
      return made.server.state.projects[0];
    };
    return { ...made, closed, dialog, fields, type, save };
  };

  it("saves other names once without the project's own name, 20 at most", async () => {
    const { dialog, fields, type, save } = await withNames(["The Loft", "Shed", ...Array.from({ length: 17 }, (_, i) => `N${i}`)]);
    const add = () => [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Add a name");
    const removes = () => [...dialog.querySelectorAll<HTMLButtonElement>('[aria-label="Remove this name"]')];
    expect(fields().map((f) => [f.value, f.maxLength]).slice(0, 2)).toEqual([["The Loft", 80], ["Shed", 80]]);

    add()!.click();
    expect([fields().length, document.activeElement, add()]).toEqual([20, fields()[19], undefined]);
    removes()[1].click();
    expect([fields().length, fields()[1].value, document.activeElement]).toEqual([19, "N0", removes()[1]]);
    removes()[18].click();
    expect(document.activeElement).toBe(add());
    while (fields().length > 1) removes()[1].click();

    for (const name of ["the loft", "HOME", " ", " Rosa,  Inc. ", "Кухня"]) {
      add()!.click();
      type(fields().at(-1)!, name);
    }
    expect((await save()).other_names).toEqual(["The Loft", "Rosa, Inc.", "Кухня"]);
  });

  it("leaves the other names alone that another device saved, unless they were changed here", async () => {
    const { server, dialog, save } = await withNames(["The Loft"]);
    server.state.projects[0].other_names = ["The Loft", "Added elsewhere"];
    dialog.querySelector<HTMLButtonElement>('[role=radio][aria-label="Rose"]')!.click();
    expect(await save()).toMatchObject({ color: "rose", other_names: ["The Loft", "Added elsewhere"] });
  });

  it("asks before it drops an added or removed name", async () => {
    const { dialog, closed } = await withNames(["The Loft"]);
    dialog.querySelector<HTMLButtonElement>('[aria-label="Remove this name"]')!.click();
    dialog.querySelector<HTMLButtonElement>('[aria-label="Close"]')!.click();
    const discard = await vi.waitFor(() => button(document.querySelector(".confirm")!, "Discard"));
    discard.click();
    expect(await closed).toBeNull();
  });

  it("stays open with the typed values and the reason when the server refuses a new project", async () => {
    let refuse = true;
    const { store, server } = await storeWith({}, (server) => (async (url: string, init?: RequestInit) => {
      if (refuse && init?.method === "POST" && new URL(url).pathname.endsWith("/projects")) {
        return new Response(JSON.stringify({ error: "Keyword has already been taken" }), { status: 422, headers: { "Content-Type": "application/json" } });
      }
      return server.fetch(url, init);
    }) as typeof server.fetch);
    const saved = projectEditor(store);
    await wait(0);
    const dialog = document.querySelector<HTMLElement>(".project-editor")!;
    const name = dialog.querySelector<HTMLInputElement>("#project-name")!;
    name.value = "Office";
    name.dispatchEvent(new Event("input", { bubbles: true }));
    const keyword = dialog.querySelector<HTMLInputElement>("#project-keyword")!;
    keyword.value = "office";
    keyword.dispatchEvent(new Event("input", { bubbles: true }));
    keyword.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    await vi.waitFor(() => expect(dialog.querySelector(".form-error")?.textContent).toBe("Another project already uses #office. Pick a different keyword."));
    expect(dialog.isConnected).toBe(true);
    expect(name.value).toBe("Office");
    expect(store.projects.size).toBe(0);

    refuse = false;
    dialog.querySelector("form")!.dispatchEvent(new Event("submit", { cancelable: true }));
    expect(await saved).toBeTruthy();
    expect(server.state.projects.map((p: { name: string }) => p.name)).toEqual(["Office"]);
  });
});
