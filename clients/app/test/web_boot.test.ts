// @vitest-environment jsdom
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, it, expect, vi, afterEach } from "vitest";
import { adoptPathRoute, flashToasts, followAccountPath, pathAccount, showFlash, takeNotificationPath } from "../src/web_boot";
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

  it("takes a clicked notification's path out of the address once", () => {
    history.replaceState(null, "", "/a1/app?x=1&notification=%2Fa1%2Fsettings%2Fai%3Fworkflow%3Dw1#/today");
    expect(takeNotificationPath()).toBe("/a1/settings/ai?workflow=w1");
    expect(location.pathname + location.search + location.hash).toBe("/a1/app?x=1#/today");
    expect(takeNotificationPath()).toBeNull();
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

  // The server's boot script, run as the page runs it after a sign-in on
  // this browser that handed over a new token.
  describe("after a new sign-in", () => {
    const script = readFileSync(join(process.cwd(), "../../crates/aquamarine-server/src/routes/web_boot.js"), "utf8");
    const signIn = (person: string) => {
      localStorage.clear();
      const before: Record<string, string> = {
        server: "https://s", token: "old", account: "a1", session_mark: "m",
        "snapshot:https://s|a1": "{}", "cursor:https://s|a1": "5", "refreshed_at:https://s|a1": "1", "link_index:https://s|a1": "{}",
        "last_person:https://s|a1": "u1", "outbox:https://s|a1|u1|tab-x": "{}", "outbox:https://s|a1|?|tab-y-1": "{}",
        held_writes: JSON.stringify({ count: 2, key: "https://s|a1|u1", workspace: "Personal" }),
        alerts_off: "true", push_account: "a1",
        "ext_auto_noted:a1:u1:people": "1", "ext_enabled:a1": "[\"people\"]"
      };
      for (const [k, v] of Object.entries(before)) localStorage.setItem(k, v);
      new Function(script.replace("__BOOT__", JSON.stringify({ server: "https://s", token: "new", account: "a2", person })))();
      return Object.fromEntries(Object.keys(localStorage).sort().map((k) => [k, localStorage.getItem(k)]));
    };
    const kept = {
      server: "https://s", token: "new", account: "a2", cursor: "0", needs_profile: "false", alerts_off: "true",
      "last_person:https://s|a1": "u1", "outbox:https://s|a1|u1|tab-x": "{}"
    };

    it("keeps the unsent writes, whose they are, that notifications are off here, and for the same person the held-writes notice and the extensions that were on", () => {
      expect(signIn("u1")).toEqual({ ...kept, "ext_auto_noted:a1:u1:people": "1","outbox:https://s|a1|?|tab-y-1": "{}", held_writes: JSON.stringify({ count: 2, key: "https://s|a1|u1", workspace: "Personal" }) });
    });

    it("drops the held-writes notice and the writes kept before the person was known for another person, and the old session's mark for anyone", () => {
      expect(signIn("u2")).toEqual(kept);
    });
  });

  // A reload during a deploy can get this page from the new server and its
  // entry script from the old one, which answers 404.
  it("says the app didn't load when its entry script fails, and reloads on its own once a minute at most", () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    sessionStorage.clear();
    const script = readFileSync(join(process.cwd(), "../../crates/aquamarine-server/src/routes/web_boot.js"), "utf8");
    const load = () => {
      document.querySelectorAll("[role=alert], script").forEach((el) => el.remove());
      new Function(script.replace("__BOOT__", JSON.stringify({ server: "https://s", token: "t", account: "a1", person: "u1" })))();
      const entry = document.createElement("script");
      entry.type = "module";
      document.body.appendChild(entry);
      entry.dispatchEvent(new Event("error"));
      return document.querySelector("[role=alert]")?.textContent;
    };

    expect(load()).toBe("Aquamarine didn't finish loading.Reload");
    expect(sessionStorage.getItem("chunk_reloaded_at")).toBe("1000000");

    vi.setSystemTime(1_010_000);
    expect(load()).toBe("Aquamarine didn't finish loading.Reload");
    expect(sessionStorage.getItem("chunk_reloaded_at")).toBe("1000000");

    vi.setSystemTime(1_070_000);
    load();
    expect(sessionStorage.getItem("chunk_reloaded_at")).toBe("1070000");
    document.querySelectorAll("[role=alert], script").forEach((el) => el.remove());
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
