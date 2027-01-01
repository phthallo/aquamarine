import { beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { canGoBack, canGoForward, pushRoute, replaceHash, restartHistory, watchHistory } from "../src/history_nav";
import { startHistory } from "../src/ui/history-buttons";

// Resolves once the browser has moved to the entry `go` asks for, after the
// events of earlier changes have fired.
const arrive = async (go: () => void) => {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await new Promise<void>((resolve) => {
    addEventListener("hashchange", () => resolve(), { once: true });
    go();
  });
};

describe("the app's place in the session history", () => {
  beforeAll(() => watchHistory());
  beforeEach(() => restartHistory());

  it("goes back only to the first screen of the visit, and forward only to the newest", async () => {
    expect([canGoBack(), canGoForward()]).toEqual([false, false]);
    pushRoute("today");
    pushRoute("page/a");
    expect([canGoBack(), canGoForward()]).toEqual([true, false]);
    await arrive(() => history.back());
    expect(location.hash).toBe("#/today");
    expect([canGoBack(), canGoForward()]).toEqual([true, true]);
    await arrive(() => history.back());
    expect([canGoBack(), canGoForward()]).toEqual([false, true]);
    await arrive(() => history.forward());
    expect([canGoBack(), canGoForward()]).toEqual([true, true]);
    // A new screen after Back: the one Forward reached is gone.
    pushRoute("calendar");
    expect([canGoBack(), canGoForward()]).toEqual([true, false]);
  });

  it("keeps an entry's place when its address is replaced", async () => {
    pushRoute("tasks/list");
    history.replaceState(null, "", `${location.pathname}#/tasks/board`);
    replaceHash("tasks/table");
    expect([canGoBack(), canGoForward()]).toEqual([true, false]);
    await arrive(() => history.back());
    expect([canGoBack(), canGoForward()]).toEqual([false, true]);
  });

  it("replaces only the screen on the served page, which has a <base>", () => {
    const base = document.head.appendChild(document.createElement("base"));
    base.href = "/client/";
    try {
      const { pathname } = location;
      pushRoute("ext/people");
      replaceHash("ext/recipes");
      expect([location.pathname, location.hash]).toEqual([pathname, "#/ext/recipes"]);
    } finally {
      base.remove();
    }
  });

  it("counts a screen reached by a followed link", async () => {
    await arrive(() => { location.hash = "#/settings"; });
    expect(canGoBack()).toBe(true);
  });

  it("stops Back at the screen where a workspace switch left it", () => {
    const store = Object.assign(new EventTarget(), { accountId: "a" as string | null });
    startHistory(false, false, store);
    pushRoute("page/b");
    store.dispatchEvent(new Event("change"));
    expect(canGoBack()).toBe(true);
    store.accountId = "b";
    store.dispatchEvent(new Event("change"));
    expect(canGoBack()).toBe(false);
  });

  it("stops Back at the screen where a sign-in left it", () => {
    pushRoute("page/b");
    watchHistory();
    expect(canGoBack()).toBe(false);
  });

  it("goes back from a screen opened after the browser's own Back passed the start", async () => {
    pushRoute("page/d");
    restartHistory();
    await arrive(() => history.back());
    expect([canGoBack(), canGoForward()]).toEqual([false, true]);
    pushRoute("page/e");
    expect([canGoBack(), canGoForward()]).toEqual([true, false]);
  });

  it("closes what is open on top when the browser goes back, and stays on the screen", async () => {
    startHistory(false, false, Object.assign(new EventTarget(), { accountId: "a" }));
    pushRoute("page/f");
    pushRoute("page/g");
    const menu = document.body.appendChild(document.createElement("div"));
    menu.setAttribute("role", "menu");
    const close = (e: KeyboardEvent) => { if (e.key === "Escape") { e.preventDefault(); menu.remove(); } };
    document.addEventListener("keydown", close, { once: true });
    history.go(-1);
    await vi.waitFor(() => expect(menu.isConnected).toBe(false));
    expect([location.hash, canGoForward()]).toEqual(["#/page/g", false]);
    await arrive(() => history.go(-1));
    expect([location.hash, canGoForward()]).toEqual(["#/page/f", true]);
  });

  it("keeps its place across a reload", async () => {
    pushRoute("page/c");
    vi.resetModules();
    const reloaded = await import("../src/history_nav");
    reloaded.watchHistory();
    expect(reloaded.canGoBack()).toBe(true);
  });
});
