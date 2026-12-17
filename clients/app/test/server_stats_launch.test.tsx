// @vitest-environment jsdom
import { describe, it, expect, vi, afterEach } from "vitest";
import { render } from "solid-js/web";
import { undoLast } from "../src/notify";
import { LaunchListGroup } from "../src/screens/server_stats_launch";
import type { Store } from "../src/store";

afterEach(() => { vi.useRealTimers(); document.body.innerHTML = ""; });

const label = () =>
  [...document.querySelectorAll(".group label")].map((l) => l.textContent).find((t) => t?.includes("address"));
const button = (text: string) => [...document.querySelectorAll("button")].find((b) => b.textContent === text)!;

describe("the launch list on server stats", () => {
  it("deletes the whole list only once the Undo window ends, and not at all after Undo", async () => {
    vi.useFakeTimers();
    const deleted: (string | undefined)[] = [];
    const api = {
      launchList: async () => ({ count: 3, max: 10_000, enabled: true }),
      deleteLaunchSignups: async (email?: string) => { deleted.push(email); }
    };
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <LaunchListGroup store={{ api } as unknown as Store} />, root);
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe("3 addresses");

    button("Delete list").click();
    expect(document.body.textContent).toContain("No addresses yet");
    await undoLast();
    expect(label()).toBe("3 addresses");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual([]);

    button("Delete list").click();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual([undefined]);
    expect(document.body.textContent).toContain("No addresses yet");
  });

  it("removes one address only once the Undo window ends, and not at all after Undo", async () => {
    vi.useFakeTimers();
    const deleted: (string | undefined)[] = [];
    const api = {
      launchList: async () => ({ count: 3, max: 10_000, enabled: true }),
      deleteLaunchSignups: async (email?: string) => { deleted.push(email); }
    };
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <LaunchListGroup store={{ api } as unknown as Store} />, root);
    await vi.advanceTimersByTimeAsync(0);
    const removeAddress = async () => {
      const input = document.querySelector<HTMLInputElement>("input[type=email]")!;
      input.value = "a@b.co";
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.form!.requestSubmit();
      await vi.advanceTimersByTimeAsync(0);
    };

    await removeAddress();
    expect(label()).toBe("2 addresses");
    await undoLast();
    expect(label()).toBe("3 addresses");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual([]);

    await removeAddress();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual(["a@b.co"]);
    expect(label()).toBe("2 addresses");
  });
});
