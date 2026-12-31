import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { undoLast, updateWithUndo } from "../src/notify";
import { finishTime } from "../src/task_time_edits";
import { times, timesOf } from "../src/task_times";
import type { Task } from "../src/types";
import { fakeServer, memoryStorage } from "./fake_server.js";

const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString();
const [fri, sat, sun] = [day(1), day(2), day(3)];
const other = (id: string, starts_at: string, done = false) => ({ id, starts_at, ends_at: new Date(Date.parse(starts_at) + 3_600_000).toISOString(), minutes: 60, done });

// A store with one task, and what it sends about it. The server leaves the
// writes unanswered, as while offline, unless told otherwise.
async function withTask(task: Partial<Task>) {
  const server = fakeServer();
  const sent: [string, string, unknown][] = [];
  const fetch = (url: string, init: RequestInit) => {
    const path = url.replace(/^.*\/api\/v1/, "");
    if (init?.method && init.method !== "GET" && path.startsWith("/tasks")) sent.push([init.method, path, JSON.parse(String(init.body || "null"))]);
    if (path.includes("/times")) return Promise.resolve(new Response(JSON.stringify(store.tasks.get("essay")), { status: 200, headers: { "content-type": "application/json" } }));
    return server.fetch(url, init);
  };
  const store: Store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as never });
  await store.refresh();
  store.tasks.set("essay", { id: "essay", title: "History essay", status: "planned", tags: [], scheduled_at: fri, duration_minutes: 120, ...task } as Task);
  const starts = () => times(store.tasks.get("essay")!).map((t) => [t.starts_at, t.done]);
  return { store, sent, starts };
}

describe("a task with several times", () => {
  it("names the time an edit is of, so that one made offline can't take another's place", async () => {
    const { store, sent } = await withTask({});
    await store.updateTask("essay", { scheduled_at: sat });
    await store.flush();
    expect(sent[0]).toEqual(["PATCH", "/tasks/essay", { scheduled_at: sat, time_id: "essay" }]);
  });

  it("undoes a move of the time that was moved, after a sync made another the next one", async () => {
    const { store, sent, starts } = await withTask({ other_times: [other("t2", sun)] });
    const [first] = timesOf(store.tasks.get("essay")!);
    await updateWithUndo(store, first, { scheduled_at: sat }, "Moved");
    await store.flush();
    // Ticked on another device: Sunday is the next one now.
    store.tasks.set("essay", { ...store.tasks.get("essay")!, time_id: "t2", scheduled_at: sun, duration_minutes: 60, other_times: [{ ...other("essay", sat, true), minutes: 120 }] });
    await undoLast();
    await store.flush();
    expect(sent.at(-1)!.slice(0, 2)).toEqual(["PATCH", "/tasks/essay/times/essay"]);
    expect(starts()).toEqual([[fri, true], [sun, false]]);
  });

  it("brings a removed time back beside the others, and a tick leaves them open", async () => {
    const { store, sent, starts } = await withTask({ other_times: [other("t2", sun)] });
    const [first] = timesOf(store.tasks.get("essay")!);
    await updateWithUndo(store, first, { scheduled_at: null }, "Unscheduled");
    expect(starts()).toEqual([[sun, false]]);
    await undoLast();
    expect(starts()).toEqual([[fri, false], [sun, false]]);
    await finishTime(store, timesOf(store.tasks.get("essay")!)[0]);
    expect(store.tasks.get("essay")!.status).toBe("planned");
    expect(starts()).toEqual([[fri, true], [sun, false]]);
    await undoLast();
    expect(starts()).toEqual([[fri, false], [sun, false]]);
    await store.flush();
    expect(sent.map(([method, path]) => `${method} ${path}`)).toEqual([
      "DELETE /tasks/essay/times/essay", "POST /tasks/essay/times", "PATCH /tasks/essay/times/essay", "PATCH /tasks/essay/times/essay"
    ]);
  });

  it("gives a new start to a new time, not to a ticked one that has the task's own id", async () => {
    const { store, sent, starts } = await withTask({ scheduled_at: null, status: "inbox", other_times: [other("essay", fri, true)] });
    await updateWithUndo(store, store.tasks.get("essay")!, { scheduled_at: sun }, "Moved");
    expect(starts()).toEqual([[fri, true], [sun, false]]);
    await store.flush();
    expect(sent[0].slice(0, 2)).toEqual(["POST", "/tasks/essay/times"]);
    await undoLast();
    expect(starts()).toEqual([[fri, true]]);
  });

  it("makes a deleted task again with all its times", async () => {
    const { store } = await withTask({ other_times: [other("t2", sat, true), other("t3", sun)] });
    const made = await store.remakeTask(store.tasks.get("essay")!);
    expect(times(store.tasks.get(store.serverId(made.id))!).map((t) => [t.starts_at, t.done])).toEqual([[fri, false], [sat, true], [sun, false]]);
  });
});
