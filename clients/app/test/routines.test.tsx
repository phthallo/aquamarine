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
  it("starts without asking, shows the estimated finish, then walks the steps to the end", async () => {
    const server = fakeServer({ routines });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn() } as unknown as Nav;
    const screen = routineRunScreen(store, nav, "r1");
    document.body.append(screen.el);
    await wait(10);

    expect(document.querySelector("[role=dialog]")).toBeNull();
    expect(screen.el.querySelector(".step-name")!.textContent).toBe("Stretch");
    expect(screen.el.querySelector(".pace")!.textContent).toMatch(/^Done around \d{1,2}:\d{2}.* · 3 min left$/);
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
});
