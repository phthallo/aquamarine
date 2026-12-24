import { describe, expect, it } from "vitest";
import { Store } from "../src/store";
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

  it("sends a change an older version queued as it is", async () => {
    expect(await edited("Price\n", "Price today\n", "Price\nBring keys\n", { older: true })).toBe("Price today\n");
  });
});
