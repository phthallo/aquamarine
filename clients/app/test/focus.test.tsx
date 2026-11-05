// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { focusScreen } from "../src/screens/focus";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Buttons show their key after the label, as in "Complete E".
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => (b.firstChild?.textContent || "").trim() === label)!;

describe("focus screen", () => {
  it("starts a session for the picked task and finishes it as done", async () => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Write", status: "inbox", position: 1, tags: [], duration_minutes: 30 }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn() } as unknown as Nav;
    const screen = focusScreen(store, nav);
    document.body.append(screen.el);

    button(screen.el, "Pick a task").click();
    await wait(10);
    (document.querySelector(".palette li") as HTMLElement).click();
    await wait(10);
    expect(screen.el.querySelector(".focus-card h2")!.textContent).toBe("Write");
    expect(screen.el.querySelector(".meta .left")!.textContent).toBe("30 min remaining");
    expect(store.runningFocus?.id).toBe("f1");

    document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "+", bubbles: true }));
    await wait(10);
    expect(screen.el.querySelector(".meta .left")!.textContent).toBe("45 min remaining");

    button(screen.el, "Complete").click();
    await wait(10);
    const finish = server.state.requests.find((r) => r.path === "/focus_sessions/f1/finish")!;
    expect(finish.body).toMatchObject({ outcome: "finished", then: "done" });
    expect(store.runningFocus).toBeNull();
    expect(store.tasks.get("t1")!.status).toBe("done");
    expect(screen.el.querySelector(".history .title")!.textContent).toBe("Write");
    screen.dispose!();
  });
});
