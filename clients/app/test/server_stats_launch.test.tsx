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
      launchList: async () => ({ count: 3, enabled: true }),
      deleteLaunchSignups: async (email?: string) => { deleted.push(email); }
    };
    const root = document.createElement("div");
    document.body.append(root);
    render(() => <LaunchListGroup store={{ api } as unknown as Store} />, root);
    await vi.advanceTimersByTimeAsync(0);
    expect(label()).toBe("3 addresses");

    button("Delete list").click();
    expect(label()).toBe("0 addresses");
    await undoLast();
    expect(label()).toBe("3 addresses");
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual([]);

    button("Delete list").click();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(deleted).toEqual([undefined]);
    expect(label()).toBe("0 addresses");
  });
});
