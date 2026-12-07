// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { settingsScreen } from "../src/screens/settings";
import { Shell } from "../src/screens/shell";
import { render } from "solid-js/web";

vi.mock("../src/platform.js", async (original) => ({ ...(await original<object>()), openExternal: vi.fn(), localFs: () => null, inTauri: () => false }));

const tick = () => new Promise((r) => setTimeout(r, 0));

async function open() {
  const server = fakeServer();
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
  await store.refresh();
  const el = settingsScreen(store).el;
  // Solid delivers input events through the document.
  document.body.append(el);
  await tick();
  const show = async (tab: string) => {
    [...el.querySelectorAll<HTMLElement>("[role=tab]")].find((t) => t.textContent === tab)!.click();
    await tick();
  };
  return { server, el, show };
}

const rowOf = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLElement>(".row")].find((r) => r.querySelector("label")?.textContent === text)!;
const button = (el: HTMLElement, text: string) => [...el.querySelectorAll<HTMLButtonElement>("button")].find((b) => b.textContent === text)!;
const submit = (form: HTMLFormElement) => form.dispatchEvent(new Event("submit", { cancelable: true }));
const type = (input: HTMLInputElement, value: string) => { input.value = value; input.dispatchEvent(new Event("input", { bubbles: true })); };

describe("settings sections", () => {
  it("opens on a list of sections on a phone, and each section has a link back to it", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const frame = () => new Promise((r) => requestAnimationFrame(r));
    try {
      const el = settingsScreen(store).el;
      document.body.append(el);
      await tick();
      expect(el.querySelector("[role=tablist]")).toBeNull();
      expect([...el.querySelectorAll(".settings-list-heading")].map((h) => h.textContent)).toEqual(["You", "AI", "Workspace", "Account"]);
      const row = (name: string) => [...el.querySelectorAll<HTMLAnchorElement>(".settings-list-row")].find((a) => a.textContent === name)!;
      expect(row("Models and tools").getAttribute("href")).toBe("#/settings/models-and-tools");

      // Outside the main view the route stays, so the section opens in place.
      row("Developer").click();
      await frame();
      expect(el.querySelector("h1")!.textContent).toBe("Developer");
      expect(el.textContent).toContain("Webhooks");
      const back = el.querySelector<HTMLAnchorElement>(".settings-back")!;
      expect(back.getAttribute("href")).toBe("#/settings");
      expect(document.activeElement).toBe(back);
      back.click();
      await frame();
      expect(document.activeElement).toBe(row("Developer"));
      row("About").click();
      await frame();
      el.querySelector<HTMLButtonElement>(".settings-panel button")!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
      await frame();
      expect(document.activeElement).toBe(row("About"));
      el.remove();

      const linked = settingsScreen(store, "about").el;
      document.body.append(linked);
      await tick();
      expect(linked.querySelector("h1")!.textContent).toBe("About");
      expect(linked.querySelector(".settings-back")).not.toBeNull();
      linked.remove();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("gives each section on a phone its own address, so Back returns to the list", async () => {
    vi.stubGlobal("matchMedia", (query: string) => ({ matches: true, media: query, addEventListener() {}, removeEventListener() {} }));
    const server = fakeServer();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    location.hash = "#/settings";
    const root = document.createElement("div");
    document.body.append(root);
    const dispose = render(() => <Shell store={store} />, root);
    try {
      const row = (name: string) => [...root.querySelectorAll<HTMLAnchorElement>(".settings-list-row")].find((a) => a.textContent === name);
      await vi.waitFor(() => expect(row("Workday")).toBeDefined());
      row("Workday")!.click();
      await vi.waitFor(() => expect(location.hash).toBe("#/settings/workday"));
      await vi.waitFor(() => expect(document.activeElement?.classList.contains("settings-back")).toBe(true));
      expect(root.querySelector(".page.settings h1")!.textContent).toBe("Workday");

      history.back();
      await vi.waitFor(() => expect(location.hash).toBe("#/settings"));
      await vi.waitFor(() => expect(document.activeElement).toBe(row("Workday")));
    } finally {
      dispose();
      root.remove();
      vi.unstubAllGlobals();
    }
  });

  it("shows a new device token once and offers no sign out for the current device", async () => {
    const { el, show } = await open();
    await show("Sign-in and devices");
    expect(rowOf(el, "This desktop").querySelector("button")).toBeNull();

    button(el, "Add device token").click();
    type(rowOf(el, "New device token").querySelector("input")!, "Phone");
    submit(rowOf(el, "New device token").querySelector("form")!);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("tok-d2");
    const writeText = vi.fn(async () => {});
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText } });
    el.querySelector<HTMLButtonElement>(".secret button")!.click();
    expect(writeText).toHaveBeenCalledWith("tok-d2");
    vi.unstubAllGlobals();
    expect(rowOf(el, "Phone").querySelector("button")!.textContent).toBe("Sign out");
  });

  it("makes a device token with full access by default, or with only the chosen scopes", async () => {
    const { el, server, show } = await open();
    await show("Sign-in and devices");
    const form = () => rowOf(el, "New device token").querySelector("form")!;
    const posted = () => server.state.requests.filter((r) => r.path === "/settings/devices" && r.method === "POST").map((r) => r.body);
    const check = (group: string, box: string) => {
      const input = [...el.querySelectorAll(`[aria-label="${group}"] label`)].find((l) => l.textContent!.trim() === box)!.querySelector("input")!;
      input.checked = !input.checked;
      input.dispatchEvent(new Event("change", { bubbles: true }));
    };

    button(el, "Add device token").click();
    type(form().querySelector("input")!, "Phone");
    submit(form());
    await tick();
    expect(posted()[0].scopes).toBeUndefined();

    button(el, "Add device token").click();
    type(form().querySelector("input")!, "Widget");
    check("Access", "Limited access");
    submit(form());
    await tick();
    expect(posted()).toHaveLength(1);
    check("Notes", "Read");
    check("Calendar", "Change");
    submit(form());
    await tick();
    expect(posted()[1].scopes).toEqual(["read:notes", "read:calendar", "write:calendar"]);
    expect(rowOf(el, "Widget").textContent).toContain("limited to notes (read), calendar (read and change)");
  });

  it("adds a workflow for each kind of start, runs it now, pauses it and deletes it with undo", async () => {
    // The Undo window of a delete is 10 seconds.
    vi.useFakeTimers();
    const wait = (ms = 20) => vi.advanceTimersByTimeAsync(ms);
    const server = fakeServer({ ai: { servers: [{ id: "s1", name: "Notion", url: "https://mcp.notion.com/mcp", enabled: true, auth_kind: "none", status: "ready", last_error: null, tools: [] }] } });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = settingsScreen(store, "models-and-tools");
    const el = screen.el;
    document.body.append(el);
    await wait();
    try {
      const form = () => el.querySelector<HTMLFormElement>("form:has(#workflow-name)")!;
      const field = <T extends HTMLElement = HTMLInputElement>(label: string) =>
        [...form().querySelectorAll(".field")].find((f) => f.querySelector(".label")!.textContent === label)!.querySelector<T>("input, select, textarea")!;
      const choose = (label: string, value: string) => {
        const select = field<HTMLSelectElement>(label);
        select.value = value;
        select.dispatchEvent(new Event("change", { bubbles: true }));
      };
      const tick = (label: string) => [...form().querySelectorAll("label")].find((l) => l.textContent === label)!.querySelector("input")!.click();
      const add = async (name: string, fill: () => void) => {
        button(el, "Add workflow").click();
        type(field("Name"), name);
        fill();
        type(field("Instructions"), `Do ${name}`);
        submit(form());
        await wait();
      };
      // The menu's item runs once the menu has closed, which jsdom never
      // reports, so after the 400 ms fallback in ui/menu-defer.
      const pick = async (name: string, item: string) => {
        const trigger = el.querySelector<HTMLElement>(`[aria-label="${name} actions"]`)!;
        trigger.focus();
        trigger.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await wait();
        const entry = [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent === item)!;
        entry.focus();
        entry.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
        await wait(450);
      };
      const sent = (method: string, path: string) => server.state.requests.filter((r) => r.method === method && r.path === path).map((r) => r.body);
      const hint = (name: string) => rowOf(el, name)?.querySelector(".hint")?.textContent;

      await add("By hand", () => {});
      await add("Mornings", () => {
        choose("Starts", "schedule");
        choose("Days", "chosen");
        tick("Mon");
        tick("Wed");
        type(field("Time"), "06:30");
        tick("Fetch web pages");
        tick("Notion");
        tick("Save at once");
      });
      await add("Often", () => {
        choose("Starts", "interval");
        type(field("Hours"), "12");
      });
      await add("On change", () => {
        choose("Starts", "change");
        choose("Record", "CalendarEvent");
        choose("Change", "deleted");
      });
      const plain = { saves: false, fetches: false, remote_server_ids: [], days: null, run_at: null, every_hours: null, on_record: null, on_action: null };
      expect(sent("POST", "/workflows")).toEqual([
        { ...plain, name: "By hand", instructions: "Do By hand", trigger: "manual" },
        { ...plain, name: "Mornings", instructions: "Do Mornings", trigger: "schedule", days: "MO,WE", run_at: "06:30", saves: true, fetches: true, remote_server_ids: ["s1"] },
        { ...plain, name: "Often", instructions: "Do Often", trigger: "interval", every_hours: 12 },
        { ...plain, name: "On change", instructions: "Do On change", trigger: "change", on_record: "CalendarEvent", on_action: "deleted" }
      ]);
      expect(form()).toBeNull();
      expect(["By hand", "Mornings", "Often", "On change"].map(hint)).toEqual(["Only when you run it", "Mon, Wed at 06:30", "Every 12 hours", "When a calendar event is deleted"]);

      await pick("By hand", "Run now");
      expect(sent("POST", "/workflows/w1/run")).toHaveLength(1);
      expect(hint("By hand")).toMatch(/^Only when you run it · ran today at \d\d:\d\d$/);

      await pick("By hand", "Pause");
      expect(sent("PATCH", "/workflows/w1")).toEqual([{ enabled: false }]);
      expect(hint("By hand")).toBe("Only when you run it · paused");

      await pick("By hand", "Delete");
      expect(rowOf(el, "By hand")).toBeUndefined();
      document.querySelector<HTMLButtonElement>("#note button")!.click();
      await wait(5000);
      expect(rowOf(el, "By hand")).toBeDefined();

      // The second delete has its own Undo window; the first one's has 5 seconds left.
      await pick("By hand", "Delete");
      // The list is read again while the delete waits.
      await pick("Often", "Run now");
      expect(rowOf(el, "By hand")).toBeUndefined();
      await wait(6000);
      expect(sent("DELETE", "/workflows/w1")).toEqual([]);
      await wait(4000);
      expect(sent("DELETE", "/workflows/w1")).toHaveLength(1);

      // Leaving Settings ends the Undo window.
      await pick("Often", "Delete");
      screen.dispose?.();
      await wait();
      expect(server.state.workflows.map((w: { name: string }) => w.name)).toEqual(["Mornings", "On change"]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("shows a new webhook's secret once", async () => {
    const { el, server, show } = await open();
    await show("Developer");
    button(el, "Add webhook").click();
    const form = el.querySelector<HTMLFormElement>("form:has(#webhook-url)")!;
    type(form.querySelector("#webhook-url")!, "https://hooks.example.com/a");
    submit(form);
    await tick();
    expect(el.querySelector(".token")!.textContent).toBe("secret-w1");
    expect(server.state.requests.find((r) => r.path === "/settings/webhooks" && r.method === "POST")!.body.events).toHaveLength(6);
  });

  it("shows what an import will do and sends nothing until it is confirmed", async () => {
    const { el, server, show } = await open();
    await show("Data");
    const input = rowOf(el, "Markdown zip or files").querySelector<HTMLInputElement>("input[type=file]")!;
    // jsdom's File has no arrayBuffer().
    const file = (part: string | Uint8Array<ArrayBuffer>, name: string) => Object.assign(new File([part], name), {
      arrayBuffer: () => Promise.resolve(typeof part === "string" ? new TextEncoder().encode(part).buffer : part.buffer)
    });
    // ideas.md has the name of the note Ideas.md makes, with other text.
    const files = [file("# Hello\n\nSee [[Other]]", "Home.md"), file("new", "Ideas.md"), file("other", "ideas.md"), file(new Uint8Array([0xff]), "Bad.md")];
    Object.defineProperty(input, "files", { value: files, configurable: true });
    input.dispatchEvent(new Event("change", { bubbles: true }));
    await vi.waitFor(() => expect(document.querySelector(".import-plan")).not.toBeNull());
    const dialog = document.querySelector<HTMLElement>(".import-plan")!;
    expect([...dialog.querySelectorAll("tbody tr")].map((r) => [...r.querySelectorAll("td")].map((c) => c.textContent))).toEqual([
      ["Bad.md", "Skipped: not UTF-8 text"], ["Home.md", "Unchanged"], ["Ideas.md", "New note"], ["ideas.md", "Imported as a copy beside the existing note"]
    ]);
    expect(dialog.textContent).toContain("1 new note, 1 as a copy, 1 unchanged, 1 skipped.");
    expect(server.state.requests.some((r) => r.path === "/settings/import")).toBe(false);
    expect(server.state.pages.map((p: { title: string }) => p.title)).toEqual(["Home"]);

    [...dialog.querySelectorAll("button")].find((b) => b.textContent === "Import")!.click();
    await vi.waitFor(() => expect(server.state.requests.some((r) => r.path === "/settings/import")).toBe(true));
    const sent = server.state.requests.find((r) => r.path === "/settings/import")!.body as FormData;
    expect(sent.getAll("notes[]").map((f) => (f as File).name)).toEqual(["Home.md", "Ideas.md", "ideas.md", "Bad.md"]);
    // The server passes over Bad.md without counting it; the result still does.
    await vi.waitFor(() => expect(document.getElementById("note")?.textContent).toContain("1 skipped."));
  });
});
