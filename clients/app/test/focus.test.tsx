// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { focusScreen } from "../src/screens/focus";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const button = (root: ParentNode, label: string) => [...root.querySelectorAll("button")].find((b) => b.textContent === label)!;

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
    expect(screen.el.querySelector(".step-name")!.textContent).toBe("Write");
    expect(screen.el.querySelector(".clock")!.textContent).toBe("30:00");
    expect(store.runningFocus?.id).toBe("f1");

    button(screen.el, "+5").click();
    await wait(10);
    expect(screen.el.querySelector(".clock")!.textContent).toBe("35:00");

    button(screen.el, "Done").click();
    await wait(10);
    const finish = server.state.requests.find((r) => r.path === "/focus_sessions/f1/finish")!;
    expect(finish.body).toMatchObject({ outcome: "finished", then: "done" });
    expect(store.runningFocus).toBeNull();
    expect(store.tasks.get("t1")!.status).toBe("done");
    expect(screen.el.querySelector(".history .n")!.textContent).toBe("Write");
    screen.dispose!();
  });
});
