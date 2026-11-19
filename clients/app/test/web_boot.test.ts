// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { adoptPathRoute, flashToasts, showFlash } from "../src/web_boot";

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
