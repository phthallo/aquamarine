// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { adoptPathRoute, flashToasts, followAccountPath, pathAccount, showFlash } from "../src/web_boot";
import { Store } from "../src/store";
import { memoryStorage } from "./fake_server.js";

afterEach(() => {
  history.replaceState(null, "", "/");
  document.getElementById("note")?.remove();
  vi.useRealTimers();
});

describe("web boot", () => {
  it("opens the settings tab an OAuth or MCP sign-in returned to", () => {
    history.replaceState(null, "", "/a1/app/settings/integrations");
    adoptPathRoute();
    expect(location.pathname + location.hash).toBe("/a1/app#/settings/integrations");

    history.replaceState(null, "", "/a1/app/settings/ai/#/today");
    adoptPathRoute();
    expect(location.pathname + location.hash).toBe("/a1/app#/today");

    history.replaceState(null, "", "/a1/app");
    adoptPathRoute();
    expect(location.pathname + location.hash).toBe("/a1/app");
  });

  it("opens the workspace the address names over the one the tab had, and keeps the address on the tab's workspace", () => {
    history.replaceState(null, "", "/a2/app");
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a2" }) as never, { session: memoryStorage({ account: "a1" }) as never, account: pathAccount() });
    expect(store.accountId).toBe("a2");
    history.replaceState(null, "", "/a2/app?x=1#/today");
    followAccountPath("a3");
    expect(location.pathname + location.search + location.hash).toBe("/a3/app?x=1#/today");
  });

  it("reads notice and alert flash as toasts and drops anything else", () => {
    expect(flashToasts([
      { kind: "notice", message: "Slack connected." },
      { kind: "alert", message: "Slack declined the connection." },
      { kind: "warning", message: "Unknown kind." },
      { kind: "alert" },
      "text"
    ])).toEqual([
      { kind: "", message: "Slack connected." },
      { kind: "error", message: "Slack declined the connection." }
    ]);
    expect(flashToasts({ kind: "notice", message: "Not a list." })).toEqual([]);
    expect(flashToasts(undefined)).toEqual([]);
  });

  it("shows each flash message in turn, once", () => {
    vi.useFakeTimers();
    window.aquamarineFlash = [{ kind: "alert", message: "Declined." }, { kind: "notice", message: "Connected." }];
    showFlash();
    const shown = () => document.getElementById("note")!;
    expect(shown().textContent).toBe("Declined.");
    expect(shown().className).toContain("error");
    vi.advanceTimersByTime(6000);
    expect(shown().textContent).toBe("Connected.");
    expect(window.aquamarineFlash).toBeUndefined();
  });
});
