import { describe, expect, it, vi } from "vitest";
import { ExtensionHost } from "../src/extensions/host";
import { inlineSandbox } from "../src/extensions/sandbox";
import { Store } from "../src/store";
import type { Task } from "../src/types";
import { mergeKeepingBoth } from "../src/word_merge";
import { fakeServer, memoryStorage } from "./fake_server.js";

type Lost = "request" | "answer" | null;

// This device changes the notes from `was` to `mine` while offline, another
// device changes them to `theirs`, and this one comes back. `lost`: what the
// network loses of the first PATCH. `later`: what the other device then
// changes the notes to, before the retry.
async function edited(was: string, mine: string, theirs: string, { lost = null as Lost, later = null as string | null, older = false } = {}) {
  const server = fakeServer({ tasks: [{ id: "t1", title: "Book the hall", status: "inbox", position: 1, tags: [], notes: was }] });
  const fetch = async (url: string, init: RequestInit) => {
    if (init?.method !== "PATCH" || !lost || server.state.down) return server.fetch(url, init);
    if (lost === "answer") await server.fetch(url, init);
    lost = null;
    throw new TypeError("fetch failed");
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as never, session: memoryStorage() });
  await store.refresh();
  server.state.down = true;
  await store.updateTask("t1", { notes: mine });
  await store.flush();
  // What an app version that didn't keep the earlier notes left in its queue.
  if (older) for (const entry of store.outbox) delete (entry as { base_notes?: string }).base_notes;
  server.state.tasks[0].notes = theirs;
  server.state.down = false;
  if (lost) {
    await store.flush();
    expect(store.pending).toBe(1);
    if (later != null) server.state.tasks[0].notes = later;
  }
  await store.flush();
  expect(store.pending).toBe(0);
  expect(store.tasks.get("t1")!.notes).toBe(server.state.tasks[0].notes);
  return server.state.tasks[0].notes;
}

describe("a task's notes changed on two devices", () => {
  it.each([
    ["a line added elsewhere", "Price\nCall Maya\n", "Price today\nCall Maya\n", "Price\nCall Maya\nBring keys\n", "Price today\nCall Maya\nBring keys\n"],
    ["a line added elsewhere after a last line with no line break", "Price\nCall Maya", "Price today\nCall Maya", "Price\nCall Maya\nBring keys", "Price today\nCall Maya\nBring keys"],
    ["both versions of the same word", "Call Maya", "Call Ben", "Call Ada", "Call Ben\nCall Ada"],
    ["both versions of a line, and not the next line, which only the other device took out", "Price\nCall Maya\nPay\n", "Price today\nCall Maya\nPay\n", "Price tomorrow\nPay\n", "Price today\nPrice tomorrow\nPay\n"],
    ["a line added elsewhere to notes cleared here", "Price\n", "", "Price\nBring keys\n", "Bring keys\n"],
    ["both notes written on a task that had none", "", "Price", "Bring keys", "Price\nBring keys"],
    ["a line moved past the one ticked here", "- [ ] Milk\n- [ ] Eggs\n", "- [ ] Milk\n- [x] Eggs\n", "- [ ] Eggs\n- [ ] Milk\n", "- [ ] Milk\n- [x] Eggs\n"],
    ["the order when each side ticks another line", "- [ ] Milk\n- [ ] Eggs\n", "- [ ] Milk\n- [x] Eggs\n", "- [x] Milk\n- [ ] Eggs\n", "- [x] Milk\n- [x] Eggs\n"],
    ["a tick here and more words elsewhere on two lines each", "- [ ] Oat milk\n- [ ] Ten eggs\n", "- [x] Oat milk\n- [x] Ten eggs\n", "- [ ] Oat milk 2L\n- [ ] Ten eggs today\n", "- [x] Oat milk 2L\n- [x] Ten eggs today\n"],
    ["a second copy of a line, added elsewhere, when this device moved the first", "Milk\nEggs\n", "Eggs\nMilk\n", "Milk\nEggs\nMilk\n", "Eggs\nMilk\nMilk\n"],
    ["a second copy of a line, added here, when the other device moved the first", "Milk\nEggs\n", "Milk\nEggs\nMilk\n", "Eggs\nMilk\n", "Eggs\nMilk\nMilk\n"],
    ["a third copy of a line, added elsewhere, when this device took one out", "Milk\nMilk\nEggs\n", "Eggs\nMilk\n", "Milk\nMilk\nEggs\nMilk\n", "Eggs\nMilk\nMilk\n"],
    ["the most copies of a line, when both devices added some", "Milk\nEggs\n", "Eggs\nMilk\nMilk\n", "Milk\nEggs\nMilk\nMilk\n", "Eggs\nMilk\nMilk\nMilk\n"],
    ["Windows line breaks from being taken for a change of every line", "Price\r\nCall Maya\r\n", "Price today\nCall Maya\n", "Price\r\nCall Maya\r\nBring keys\r\n", "Price today\nCall Maya\nBring keys\n"]
  ])("keeps %s", async (_what, was, mine, theirs, merged) => {
    expect(await edited(was, mine, theirs)).toBe(merged);
  });

  // Every line has its own identity here, repeated text included, so the
  // expected lines come from the edits and not from a second merge.
  it("keeps every line that neither side removed, and every line that one side wrote", () => {
    let seed = 7;
    const pick = (n: number) => (seed = (seed * 48271) % 2147483647) % n;
    type Line = { id: number; text: string };
    const TEXTS = ["- [ ] Milk", "- [ ] Eggs", "- [ ] Milk", "- [ ] Rice", "- [ ] Tea", "- [ ] Eggs"];
    const text = (list: Line[]) => list.map((l) => `${l.text}\n`).join("");
    const count = (list: string[], line: string) => list.filter((l) => l === line).length;
    for (let round = 0; round < 20000; round++) {
      const was: Line[] = Array.from({ length: 1 + pick(6) }, (_, id) => ({ id, text: TEXTS[id] }));
      const side = (who: string) => {
        const now = was.map((l) => ({ ...l }));
        for (let i = 1 + pick(3); i > 0; i--) {
          const at = pick(now.length + 1), kind = pick(4), line = now[at];
          if (kind === 0) now.splice(at, 0, { id: -1, text: `- [ ] ${who}${i}` });
          else if (!line) continue;
          else if (kind === 1) now[at] = { id: -1, text: `${line.text.replace("[ ]", "[x]")} ${who}` };
          else if (kind === 2) now.splice(pick(now.length), 0, ...now.splice(at, 1));
          else now.splice(at, 1);
        }
        return now;
      };
      const mine = side("mine"), theirs = side("theirs");
      const merged = mergeKeepingBoth(text(was), text(mine), text(theirs));
      const got = merged.split("\n").slice(0, -1);
      const left = was.filter((l) => mine.some((m) => m.id === l.id) && theirs.some((t) => t.id === l.id)).map((l) => l.text);
      const wrote = [...mine, ...theirs].filter((l) => l.id === -1).map((l) => l.text);
      const missing = [...new Set([...left, ...wrote])].filter((line) => count(got, line) < count([...left, ...wrote], line));
      const back = got.filter((line) => was.some((l) => l.text === line) && (!mine.some((l) => l.text === line) || !theirs.some((l) => l.text === line)));
      expect({ missing, back }, JSON.stringify({ was: text(was), mine: text(mine), theirs: text(theirs), merged })).toEqual({ missing: [], back: [] });
    }
  });

  it("keeps each line of long notes once when the texts are too far apart to compare in order", () => {
    const was = Array.from({ length: 1500 }, (_, i) => `Line ${i}`);
    const mine = was.map((l, i) => (i % 2 ? l : `${l} mine`)), theirs = [...was].reverse().concat("Added");
    const merged = mergeKeepingBoth(was.join("\n"), mine.join("\n"), theirs.join("\n")).split("\n");
    expect(merged).toEqual([...mine, "Added"]);
  });

  it("keeps a line this device added once when the server saved it, lost the answer and the other device changed it", async () => {
    expect(await edited("Call Maya", "Call Ben", "Call Maya", { lost: "answer", later: "Call Ben at 5" })).toBe("Call Ben at 5");
  });

  it.each([
    ["the line it changed", "Call Maya", "Call Ben", "Call Maya at 5", "Call Ben\nCall Maya at 5"],
    ["a tick, when the other device ticks another line", "- [ ] Milk\nPay\n- [ ] Eggs\n", "- [ ] Milk\nPay\n- [x] Eggs\n", "- [x] Milk\nPay\n- [ ] Eggs\n", "- [x] Milk\nPay\n- [x] Eggs\n"]
  ])("keeps %s when the request never reached the server and the other device changed the notes", async (_what, was, mine, later, merged) => {
    expect(await edited(was, mine, was, { lost: "request", later })).toBe(merged);
  });

  it.each(["request", "answer"] as const)("adds nothing twice when the first send loses its %s", async (lost) => {
    expect(await edited("Call Maya", "Call Ben", "Call Ada\nBring keys", { lost })).toBe("Call Ben\nCall Ada\nBring keys");
  });

  it.each([
    ["", "Socks", "Socks\nCall Maya\nBring keys"],
    [" and the line another device added", "Socks\nCharger", "Socks\nCall Maya\nBring keys\nCharger"]
  ])("keeps the text of a refused edit in the edit queued after it%s", async (_what, theirs, merged) => {
    const server = fakeServer({ tasks: [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], notes: "Socks" }] });
    let refused = 0;
    const fetch = async (url: string, init: RequestInit) => {
      server.state.refuse = init?.method === "PATCH" && !server.state.down && refused++ === 0;
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as never, session: memoryStorage() });
    await store.refresh();
    server.state.down = true;
    await store.updateTask("t1", { notes: "Socks\nCall Maya", assignee_id: "gone" });
    await store.updateTask("t1", { notes: "Socks\nCall Maya\nBring keys" });
    await store.flush();
    server.state.tasks[0].notes = theirs;
    server.state.down = false;
    await store.flush();
    expect(refused).toBe(2);
    expect(store.pending).toBe(0);
    expect(server.state.tasks[0].notes).toBe(merged);
  });

  // The other device saves after this one read the task and before its PATCH
  // arrives: `saves` holds one save for each PATCH.
  // `lost`: the first answer is lost after the server saved the change.
  async function savedMeanwhile(saves: Partial<Task>[], { was = "Socks\n", mine = "Socks\nHat\n", lost = false } = {}) {
    let clock = 0;
    const stamp = () => new Date(Date.UTC(2026, 11, 1) + ++clock).toISOString();
    const server = fakeServer({ tasks: [{ id: "t1", title: "Pack", status: "inbox", position: 1, tags: [], notes: was, updated_at: stamp() }] });
    const fetch = async (url: string, init: RequestInit) => {
      if (init?.method === "PATCH" && lost) {
        await server.fetch(url, init);
        lost = false;
        throw new TypeError("fetch failed");
      }
      const save = init?.method === "PATCH" && saves.shift();
      if (save) Object.assign(server.state.tasks[0], save, { updated_at: stamp() });
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as never, session: memoryStorage() });
    const refusals: string[] = [];
    store.addEventListener("refused", (e) => refusals.push((e as CustomEvent<string>).detail));
    await store.refresh();
    await store.updateTask("t1", { notes: mine });
    await store.flush();
    return { store, task: server.state.tasks[0] as Task, refusals };
  }

  it.each([
    ["a line that starts like one saved elsewhere", "", "Pay rent\n", "Pay rent for Ada\n", "Pay rent\nPay rent for Ada\n"],
    ["a second copy of a line, when the other device added one", "Mon\nTue\n", "Mon\nEggs\nTue\nEggs\n", "Mon\nEggs\nTue\n", "Mon\nEggs\nTue\nEggs\n"]
  ])("keeps %s between the read and the write", async (_what, was, mine, theirs, merged) => {
    const { store, task } = await savedMeanwhile([{ notes: theirs }], { was, mine });
    expect(store.pending).toBe(0);
    expect(task.notes).toBe(merged);
  });

  it("leaves out a line that the other device took out after the server saved it and lost the answer", async () => {
    const { store, task } = await savedMeanwhile([{ notes: "Socks\n" }], { lost: true });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(task.notes).toBe("Socks\n");
  });

  it.each([
    ["notes that the other device saved", [{ notes: "Scarf\nSocks\n" }], { notes: "Scarf\nSocks\nHat\n" }],
    ["notes that it saved twice", [{ notes: "Scarf\nSocks\n" }, { notes: "Scarf\nBelt\nSocks\n" }], { notes: "Scarf\nBelt\nSocks\nHat\n" }],
    ["a reminder that it set", [{ reminder_minutes: 10 }], { notes: "Socks\nHat\n", reminder_minutes: 10 }]
  ])("keeps %s between the read and the write", async (_what, saves, saved) => {
    const { store, task } = await savedMeanwhile(saves);
    expect(store.pending).toBe(0);
    expect(task).toMatchObject(saved);
    expect(store.tasks.get("t1")).toMatchObject(saved);
  });

  it("keeps an edit queued when the task changes at every try, and sends it later", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { store, task, refusals } = await savedMeanwhile(["A", "B", "C"].map((line) => ({ notes: `${line}\nSocks\n` })));
      expect(task.notes).toBe("C\nSocks\n");
      expect(store.pending).toBe(1);
      expect(refusals).toEqual([]);
      vi.setSystemTime(Date.now() + 60_000);
      await store.flush();
      expect(store.pending).toBe(0);
      expect(task.notes).toBe("C\nSocks\nHat\n");
    } finally {
      vi.useRealTimers();
    }
  });

  // A task with the notes `was` and an extension that may change it. `saved`:
  // another device saves notes.
  async function withExtension(was: string) {
    const id = "00000000-0000-4000-8000-000000000001";
    let clock = 0;
    const stamp = () => new Date(Date.UTC(2026, 11, 1) + ++clock).toISOString();
    const server = fakeServer({ tasks: [{ id, title: "Pack", status: "inbox", position: 1, tags: [], notes: was, updated_at: stamp() }] });
    const task = server.state.tasks[0] as Task;
    let onPatch = () => {};
    const api = async (url: string, init: RequestInit) => {
      if (init?.method === "PATCH") onPatch();
      return server.fetch(url, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: api as never, session: memoryStorage() });
    await store.refresh();
    const manifest = { id: "probe", name: "Probe", version: "1.0.0", minAppVersion: "0.1.0", main: "main.js", scopes: ["read:tasks", "write:tasks"] };
    const files = async (url: string) => new Response(url.endsWith("manifest.json") ? JSON.stringify(manifest) : url.endsWith("index.json") ? JSON.stringify([{ id: "probe", name: "Probe", url: "probe/" }]) : "");
    const host = new ExtensionHost(store, { fetch: files as typeof fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index())[0]);
    await host.enable("probe");
    await store.flush();
    return {
      id, server, store, task,
      saved: (notes: string) => { Object.assign(task, { notes, updated_at: stamp() }); },
      beforePatch: (run: () => void) => { onPatch = run; },
      update: (attrs: Partial<Task>) => host.call("probe", "tasks.update", [id, attrs]),
      answer: (method: "tasks.complete" | "tasks.reopen" | "tasks.update") => host.call("probe", method, method === "tasks.update" ? [id, { title: "Pack today" }] : [id]),
      read: (method: "tasks.get" | "tasks.list") => host.call("probe", method, method === "tasks.get" ? [id] : [])
    };
  }

  it.each([
    ["notes changed elsewhere", "Socks\n", "Socks\nHat\n", "Scarf\nSocks\n", "Scarf\nSocks\nHat\n"],
    ["a line that starts like one added elsewhere", "", "Pay rent\n", "Pay rent for Ada\n", "Pay rent\nPay rent for Ada\n"]
  ])("keeps %s while an extension's change of them waited", async (_what, was, mine, theirs, merged) => {
    const { server, store, task, saved, update } = await withExtension(was);
    server.state.down = true;
    await store.refresh().catch(() => {});
    expect(store.offline).toBe(true);
    await update({ notes: mine });
    await store.flush();
    saved(theirs);
    server.state.down = false;
    await store.flush();
    expect(store.pending).toBe(0);
    expect(task.notes).toBe(merged);
  });

  it.each([
    ["extension", "extension"],
    ["extension", "app"],
    ["app", "extension"]
  ])("keeps the text of the %s's refused edit in the %s's edit queued after it", async (first, second) => {
    const { id, server, store, task, saved, update } = await withExtension("Socks\n");
    const change = (who: string, attrs: Partial<Task>) => (who === "app" ? store.updateTask(id, attrs) : update(attrs));
    server.state.down = true;
    await change(first, { notes: "Socks\nHat\n", project_id: "00000000-0000-4000-8000-000000000009" });
    await change(second, { notes: "Socks\nHat\nBelt\n" });
    await store.flush();
    saved("Scarf\nSocks\n");
    server.state.down = false;
    server.state.refuse = true;
    store.addEventListener("refused", () => { server.state.refuse = false; });
    await store.flush();
    expect(server.state.refuse).toBe(false);
    expect(store.pending).toBe(0);
    expect(task.notes).toBe("Scarf\nSocks\nHat\nBelt\n");
  });

  it.each(["tasks.get", "tasks.list"] as const)("keeps a line synced after an extension read the notes with %s", async (method) => {
    const { store, task, saved, update, read } = await withExtension("Socks\n");
    await read(method);
    saved("Socks\nScarf\n");
    await store.refresh();
    expect(store.tasks.get(task.id)?.notes).toBe("Socks\nScarf\n");
    await update({ notes: "Socks\nHat\n" });
    expect(task.notes?.split("\n").sort()).toEqual(["", "Hat", "Scarf", "Socks"]);
    // Its next change is made on the text it sent, without the synced line.
    await update({ notes: "Socks\nHat\nBelt\n" });
    expect(task.notes?.split("\n").sort()).toEqual(["", "Belt", "Hat", "Scarf", "Socks"]);
    // Once it read the merged notes, a line it takes out of them stays out.
    await read(method);
    await update({ notes: "Socks\nHat\nBelt\n" });
    expect(task.notes).toBe("Socks\nHat\nBelt\n");
  });

  it.each([
    ["more words", "", "Pay\n", "Pay rent\n"],
    ["a line taken out again", "Socks\n", "Socks\nHat\n", "Socks\n"]
  ])("saves the last of two overlapping changes by an extension: %s", async (_what, was, first, last) => {
    const { task, update } = await withExtension(was);
    await Promise.all([update({ notes: first }), update({ notes: last })]);
    expect(task.notes).toBe(last);
  });

  it("keeps the text of an extension's refused change in the one made on top of it", async () => {
    const { server, task, saved, update, beforePatch } = await withExtension("Socks\n");
    saved("Scarf\nSocks\n");
    let sent = 0;
    beforePatch(() => { server.state.refuse = sent++ === 0; });
    const [refused] = await Promise.allSettled([update({ notes: "Socks\nHat\n" }), update({ notes: "Socks\nHat\nBelt\n" })]);
    expect(refused.status).toBe("rejected");
    expect(task.notes).toBe("Scarf\nSocks\nHat\nBelt\n");
  });

  it("keeps a line synced before an extension's edit that wasn't made on the refused one", async () => {
    const { id, server, store, task, saved, update, read } = await withExtension("Socks\n");
    await read("tasks.get");
    saved("Socks\nScarf\n");
    await store.refresh();
    server.state.down = true;
    await store.updateTask(id, { notes: "Socks\nScarf\nHat\n" });
    await update({ notes: "Socks\nBelt\n" });
    await store.flush();
    server.state.down = false;
    server.state.refuse = true;
    store.addEventListener("refused", () => { server.state.refuse = false; });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(task.notes?.split("\n").sort()).toEqual(["", "Belt", "Scarf", "Socks"]);
  });

  it("leaves out a line taken out again after a later edit wrote the refused edit's text once more", async () => {
    const { id, server, store, task } = await withExtension("Socks\n");
    server.state.down = true;
    for (const notes of ["Socks\nHat\n", "Socks\n", "Socks\nHat\n", "Socks\n"]) await store.updateTask(id, { notes });
    await store.flush();
    server.state.down = false;
    server.state.refuse = true;
    store.addEventListener("refused", () => { server.state.refuse = false; });
    await store.flush();
    expect(store.pending).toBe(0);
    expect(task.notes).toBe("Socks\n");
  });

  it.each(["tasks.complete", "tasks.reopen", "tasks.update"] as const)("keeps a line synced after %s gave an extension its first copy of the task", async (method) => {
    const { store, task, saved, update, answer } = await withExtension("Socks\n");
    await answer(method);
    saved("Socks\nScarf\n");
    await store.refresh();
    await update({ notes: "Socks\nHat\n" });
    expect(task.notes?.split("\n").sort()).toEqual(["", "Hat", "Scarf", "Socks"]);
  });

  it("keeps an extension's change queued when the task changes at every try", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      const { store, task, saved, update, beforePatch } = await withExtension("Socks\n");
      let left = 6;
      beforePatch(() => { if (left) saved(`Scarf ${left--}\nSocks\n`); });
      await update({ notes: "Socks\nHat\n" });
      await store.flush();
      expect(store.pending).toBe(1);
      vi.setSystemTime(Date.now() + 60_000);
      await store.flush();
      expect(store.pending).toBe(0);
      expect(task.notes).toBe("Scarf 1\nSocks\nHat\n");
    } finally {
      vi.useRealTimers();
    }
  });

  it("sends a change an older version queued as it is", async () => {
    expect(await edited("Price\n", "Price today\n", "Price\nBring keys\n", { older: true })).toBe("Price today\n");
  });
});
