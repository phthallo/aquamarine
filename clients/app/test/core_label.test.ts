// The label of a linked task that is not on this device: a deleted one is
// asked for once, a failed request again next time.
import { describe, it, expect, vi } from "vitest";
import { coreLabel } from "../src/links";
import { ApiError } from "../src/api";
import type { Store } from "../src/store";

const storeWith = (task: () => Promise<unknown>) => ({ tasks: new Map(), api: { task: vi.fn(task) } }) as unknown as Store & { api: { task: ReturnType<typeof vi.fn> } };

describe("coreLabel", () => {
  it("asks the server once for a task it answered 404 for", async () => {
    const store = storeWith(() => Promise.reject(new ApiError(404, "Not found")));
    expect(await coreLabel(store, "task", "gone-1")).toBeNull();
    expect(await coreLabel(store, "task", "gone-1")).toBeNull();
    expect(store.api.task).toHaveBeenCalledTimes(1);
  });

  it("asks again after a request that failed for another reason", async () => {
    const store = storeWith(() => Promise.reject(new ApiError(500, "Server error")));
    await coreLabel(store, "task", "flaky-1");
    await coreLabel(store, "task", "flaky-1");
    expect(store.api.task).toHaveBeenCalledTimes(2);
  });
});
