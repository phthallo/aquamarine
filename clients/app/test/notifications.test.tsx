// @vitest-environment jsdom
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { render } from "solid-js/web";
import { follow, Notifications } from "../src/screens/notifications";
import type { Nav } from "../src/screens/shell";

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const notifications = [
  { id: "n1", kind: "task_due", title: "Old", body: null, path: null, read_at: "2026-11-01T10:00:00Z", created_at: "2026-11-01T09:00:00Z" },
  { id: "n2", kind: "routine_due", title: "Morning", body: "start now", path: "/a1/routines/r1/runs/new", read_at: null, created_at: "2026-10-30T09:00:00Z" }
];

describe("follow", () => {
  it("maps the Rails paths notifications carry to client routes", () => {
    const nav = { go: vi.fn(), task: vi.fn() };
    expect(follow(nav, "/a1/routines/r1/runs/new")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("routines/r1");
    expect(follow(nav, "/a1/settings/connections")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("settings");
    expect(follow(nav, "/a1/pages/p1")).toBe(true);
    expect(nav.go).toHaveBeenLastCalledWith("page/p1");
    expect(follow(nav, "/a1/tasks/t1")).toBe(true);
    expect(nav.task).toHaveBeenCalledWith("t1");
    expect(follow(nav, "/a1/report")).toBe(false);
    expect(follow(nav, null)).toBe(false);
  });
});

describe("notifications popover", () => {
  it("lists unread first, marks one read on click and follows its path", async () => {
    const server = fakeServer({ notifications });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    expect(store.unreadCount).toBe(1);
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);
    const rows = () => [...el.querySelectorAll<HTMLElement>(".notif")];
    expect(rows().map((r) => r.querySelector(".title")!.textContent)).toEqual(["Morning", "Old"]);
    expect(rows()[0].classList.contains("unread")).toBe(true);

    rows()[0].click();
    await wait(10);
    expect(nav.go).toHaveBeenCalledWith("routines/r1");
    expect(store.unreadCount).toBe(0);
    expect(el.querySelector(".notif.unread")).toBeNull();
    expect(el.querySelector(".pop-head button")).toBeNull();
    dispose();
  });

  it("shows a notification with nowhere to go as text with its own Mark read", async () => {
    const server = fakeServer({ notifications: [{ id: "n3", kind: "other", title: "Report ready", body: null, path: "/a1/report", read_at: null, created_at: "2026-11-02T09:00:00Z" }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const nav = { go: vi.fn(), task: vi.fn() } as unknown as Nav;
    const el = document.createElement("div");
    document.body.append(el);
    const dispose = render(() => <Notifications store={store} nav={nav} />, el);

    const row = el.querySelector<HTMLElement>(".notif")!;
    expect(row.tagName).toBe("DIV");
    row.click();
    await wait(10);
    expect(store.unreadCount).toBe(1);

    [...row.querySelectorAll("button")].find((b) => b.textContent === "Mark read")!.click();
    await wait(10);
    expect(store.unreadCount).toBe(0);
    expect(el.querySelector(".notif button")).toBeNull();
    expect(nav.go).not.toHaveBeenCalled();
    dispose();
  });
});
