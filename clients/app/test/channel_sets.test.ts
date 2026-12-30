import { describe, expect, it, vi } from "vitest";
import { ApiError } from "../src/api";
import type { Channels, Finished } from "../src/channels";
import { Deck, workItem } from "../src/channel_sets";
import type { Store } from "../src/store";

const work = (id: string, version = 3): Finished => ({ id, version, task_id: `t-${id}`, title: `Task ${id}`, channel: "general", at: "2026-12-30T09:00:00Z", agent: "Codex", said: "", checker: "Gemini CLI", why: "passed", wrong: null, recommend: null, by_member: false });

describe("a card for several", () => {
  it("sends the version that was seen, keeps what failed, and gives a lost answer no second time", async () => {
    const sent: [string, any][] = [];
    const answers: (() => unknown)[] = [() => ({}), () => { throw new TypeError("Failed to fetch"); }];
    const store = { generation: 1, stale: () => false, sync: vi.fn(), api: { post: vi.fn(async (path: string, body: any) => { sent.push([path, body]); return (answers.shift() ?? (() => ({})))(); }) } } as unknown as Store;
    const settled: string[] = [];
    const channels = { settled: (w: Finished) => settled.push(w.id), touched: vi.fn() } as unknown as Channels;
    const deck = new Deck(store, channels, "check");
    const items = ["a", "b", "c"].map((id) => workItem(work(id)));

    expect((await deck.decide(items))?.text).toBe("Moved “Task a” to Done");
    expect(settled).toEqual(["a"]);
    // Nothing more goes out once the connection is lost.
    expect(sent.map(([path]) => path)).toEqual(["/channels/checks/a", "/channels/checks/b"]);
    expect(deck.failed[0]()).toBeTruthy();

    expect((await deck.decide(items.slice(1)))?.text).toBe("Moved 2 tasks to Done");
    const [, lost, again] = sent.map(([, body]) => body);
    expect(again).toEqual(lost);
    expect(lost).toMatchObject({ done: true, version: 3 });
  });

  it.each([{ anyway: true }, { text: "Sort the names" }])("sends a task that changed only for a second press, with the change that was shown: %o", async (how) => {
    const { anyway: _, ...first } = { anyway: false, ...how };
    const sent: any[] = [];
    const changed = () => { throw new ApiError(409, "The task changed since it was checked.", { changes: [{ field: "notes" }], task_version: "v2" }); };
    const answers = [changed, () => ({})];
    const store = { generation: 1, stale: () => false, sync: vi.fn(), api: { post: vi.fn(async (_: string, body: any) => { sent.push(body); return answers.shift()!(); }) } } as unknown as Store;
    const deck = new Deck(store, { settled: vi.fn(), touched: vi.fn() } as unknown as Channels, "check");
    const item = workItem(work("a"));
    expect(await deck.decide([item], first)).toBeNull();
    expect(sent[0].task_version).toBeUndefined();
    expect(deck.mark(item).ticked[0]()).toBe(false);
    expect(await deck.decide([item], how)).not.toBeNull();
    expect(sent[1].task_version).toBe("v2");
  });
});
