// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { routineEditor, routineRunScreen } from "../src/screens/routines";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label)!;
const routines = [{ id: "r1", name: "Morning", steps: [{ name: "Stretch", predicted_seconds: 60 }, { name: "Coffee", predicted_seconds: 120 }], predicted_seconds: 180 }];

describe("routine run", () => {
  it("lists the steps and waits for Start, shows the estimated finish, then walks the steps to the end", async () => {
    const server = fakeServer({ routines });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn() } as unknown as Nav;
    const screen = routineRunScreen(store, nav, "r1");
    document.body.append(screen.el);
    await wait(10);

    const starts = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/routines/r1/runs").length;
    expect(starts()).toBe(0);
    expect(screen.el.querySelector(".step-name")!.textContent).toBe("Morning");
    expect([...screen.el.querySelectorAll(".steps .step .n")].map((n) => n.textContent)).toEqual(["Stretch", "Coffee"]);
    button(screen.el, "Start").click();
    await wait(10);
    expect(starts()).toBe(1);
    expect(screen.el.querySelector(".step-name")!.textContent).toBe("Stretch");
    expect(screen.el.querySelector(".pace")!.textContent).toMatch(/^Done around \d{1,2}:\d{2}.* 3 min left$/);
    expect([...screen.el.querySelectorAll(".steps .step .n")].map((n) => n.textContent)).toEqual(["Stretch", "Coffee"]);

    button(screen.el, "Done").click();
    await wait(10);
    expect(screen.el.querySelector(".step-name")!.textContent).toBe("Coffee");
    expect(screen.el.querySelector(".steps .step.done .n")!.textContent).toBe("Stretch");

    button(screen.el, "Done").click();
    await wait(10);
    expect(screen.el.querySelector(".finished")!.textContent).toBe("Done");
    button(screen.el, "Back to routines").click();
    expect(nav.go).toHaveBeenCalledWith("routines");
    screen.dispose!();
  });

  it("leaves optional steps not yet started out of the time left, as the server's finish does", async () => {
    const steps = [{ name: "Stretch", predicted_seconds: 60 }, { name: "Read", predicted_seconds: 600, optional: true }, { name: "Coffee", predicted_seconds: 120 }];
    const server = fakeServer({ routines: [{ id: "r1", name: "Morning", steps, predicted_seconds: 780 }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const screen = routineRunScreen(store, { go: vi.fn(), replace: vi.fn() } as unknown as Nav, "r1", true);
    document.body.append(screen.el);
    await wait(10);
    expect(screen.el.querySelector(".pace")!.textContent).toMatch(/ 3 min left$/);
    screen.dispose!();
  });

  it("starts at once when a Start button opened it, and resumes a run in progress without starting another", async () => {
    const server = fakeServer({ routines });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), replace: vi.fn() } as unknown as Nav;
    const starts = () => server.state.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/routines/r1/runs").length;

    const first = routineRunScreen(store, nav, "r1", true);
    document.body.append(first.el);
    await wait(10);
    expect(starts()).toBe(1);
    expect(first.el.querySelector(".step-name")!.textContent).toBe("Stretch");
    // The address loses its start marker, so a reload does not start again.
    expect(nav.replace).toHaveBeenCalledWith("routines/r1");
    first.dispose!();
    first.el.remove();

    const again = routineRunScreen(store, nav, "r1");
    document.body.append(again.el);
    await wait(10);
    expect(starts()).toBe(1);
    expect(again.el.querySelector(".step-name")!.textContent).toBe("Stretch");
    again.dispose!();
  });

  it("fetches a routine the first sync has not brought instead of calling it deleted, and says deleted only when the server has none", async () => {
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ routines }).fetch });
    const screen = routineRunScreen(store, { go: vi.fn() } as unknown as Nav, "r1");
    document.body.append(screen.el);
    expect(screen.el.querySelector(".empty-state-title")).toBeNull();
    await vi.waitFor(() => expect(button(screen.el, "Start")).toBeDefined());
    screen.dispose!();

    const gone = routineRunScreen(store, { go: vi.fn() } as unknown as Nav, "missing");
    document.body.append(gone.el);
    await vi.waitFor(() => expect(gone.el.querySelector(".empty-state-title")).not.toBeNull());
    gone.dispose!();
  });
});

describe("routine editor", () => {
  it("asks before dropping a colour that was picked and not saved", async () => {
    const server = fakeServer({ routines });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    void routineEditor(store, "r1");
    await wait(10);

    const dialog = document.querySelector(".routine-editor")!;
    const teal = dialog.querySelector<HTMLElement>("[role=radio][aria-label=Teal]")!;
    teal.click();
    expect(teal.getAttribute("aria-checked")).toBe("true");

    document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape", cancelable: true, bubbles: true }));
    await wait(0);
    expect(document.querySelector(".confirm")!.textContent).toContain("Discard changes?");
    expect(document.querySelector(".routine-editor")).not.toBeNull();
  });

  const edit = async () => {
    document.body.innerHTML = "";
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fakeServer({ routines }).fetch });
    await store.refresh();
    void routineEditor(store, "r1");
    await wait(10);
    return document.querySelector(".routine-editor")!;
  };

  it("asks before dropping a change made in a step's menu and not saved", async () => {
    const dialog = await edit();
    const enter = () => document.activeElement!.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", cancelable: true, bubbles: true }));
    dialog.querySelector<HTMLElement>("[aria-label='More for step 1']")!.focus();
    enter();
    await wait(10);
    [...document.querySelectorAll<HTMLElement>("[role=menuitem]")].find((i) => i.textContent!.trim() === "Move down")!.focus();
    enter();
    expect([...dialog.querySelectorAll<HTMLInputElement>(".rt-name")].map((i) => i.value)).toEqual(["Coffee", "Stretch"]);
    button(dialog, "Cancel").click();
    await vi.waitFor(() => expect(document.querySelector(".confirm")?.textContent).toContain("Discard changes?"));
  });

  it("keeps the focus in a step's name while it is typed", async () => {
    const field = (await edit()).querySelector<HTMLInputElement>("[aria-label='Step 2']")!;
    field.focus();
    field.value = "Coffee and";
    field.dispatchEvent(new InputEvent("input", { bubbles: true }));
    expect(document.activeElement).toBe(field);
  });
});
