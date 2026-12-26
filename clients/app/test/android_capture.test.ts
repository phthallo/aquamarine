// @vitest-environment jsdom
// Text from the phone's capture box (src/android_capture.ts, takeIn in src/capture.ts).
import { Blob as NodeBlob, File as NodeFile } from "node:buffer";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { watchCapture } from "../src/android_capture";
import { ApiError } from "../src/api";
import { keysFor } from "../src/collection_keys";
import { alsoDeleted } from "../src/screens/confirm";
import { Store } from "../src/store";
import { saveAgreedHost, saveCaptureAiHost } from "../src/suggest_setting";
import type { AiProvider } from "../src/types";
import { clearUndo, redoLast, undoLast } from "../src/notify";
import { encryptPages } from "./account_key_fixture";
import { fakeAi, fakeServer, memoryStorage, SIGN_IN_CODE } from "./fake_server.js";

const UUID = "7b1f3c52-9f4e-4b9e-8a55-2f1f0c6f7d01";
const OTHER = "7b1f3c52-9f4e-4b9e-8a55-2f1f0c6f7d02";
const TODAY = { id: "today", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" };
const YESTERDAY = { id: "yesterday", title: "2026-11-02", body: "", updated_at: "2026-11-02T10:00:00Z" };
const MEETING = { id: "m1", kind: "page", title: "Design review", body: "", updated_at: "2026-11-01T10:00:00Z" };

interface Waiting { id: string; at: string; text: string; again?: boolean; sent?: true; shared?: true; account?: string; files?: Shared[] }
// Without `words` the phone can no longer read the file.
interface Shared { id: string; name: string; type: string; words?: string }
const PHOTO: Shared = { id: "7b1f3c52-9f4e-4b9e-8a55-2f1f0c6f7da1", name: "Lease page 1.jpg", type: "image/jpeg", words: "a photo of the lease" };
const PDF: Shared = { id: "7b1f3c52-9f4e-4b9e-8a55-2f1f0c6f7da2", name: "lease.pdf", type: "application/pdf", words: "" };

describe("text from the phone's capture box", () => {
  let store: Store;
  beforeEach(() => {
    localStorage.clear();
    // The fake server's `Response` can't read the bytes of jsdom's own File.
    vi.stubGlobal("File", NodeFile);
    vi.stubGlobal("Blob", NodeBlob);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:15:00Z"));
  });
  afterEach(() => {
    store.stop();
    vi.unstubAllGlobals();
    vi.useRealTimers();
    delete window.aquamarineCapture;
  });

  // `phone.waiting` is what the phone still holds, and `phone.sent` what the
  // page told it. CaptureStore.kt `answer` is what it plays. `taken`: what the
  // server did with an entry the phone may have sent; null loses the answer.
  // `phone.drafts`: the workspaces whose box has unsaved files; null when the
  // phone can't say. `phone.unread`: the ids of what it has no key to open.
  async function open(waiting: Waiting[], { blocks = [] as unknown[], events = [] as unknown[], timezone = "UTC", token = true, taken = (): object | null => null, providers = [] as unknown[], ai: aiOn = true } = {}) {
    const server = fakeServer({ today: "2026-11-03", pages: [TODAY, YESTERDAY, MEETING].map((p) => ({ ...p })), events, preferences: { timezone } });
    server.me.user.ai_enabled = aiOn;
    server.me.accounts.push({ id: "a2", name: "Club" });
    const ai = fakeAi(server, [], { blocks, aiProviders: providers });
    // Each note's text when a run started.
    const atRuns: string[] = [];
    const phone = { waiting: [...waiting], drafts: [] as string[] | null, unread: [] as string[], sent: [] as any[], nudge: () => window.aquamarineCapture!.onmessage!({ data: JSON.stringify({ look: true }) }) };
    window.aquamarineCapture = {
      onmessage: null,
      postMessage(json) {
        const message = JSON.parse(json);
        phone.sent.push(message);
        if (message.do === "taken") phone.waiting = phone.waiting.filter((e) => e.id !== message.id);
        if (message.do === "forget") phone.waiting = phone.waiting.filter((e) => (e.account ?? "a1") !== message.account);
        if (message.ask == null) return;
        const entries = phone.waiting.filter((e) => (e.account ?? "a1") === message.account && !phone.unread.includes(e.id))
          .map(({ id, at, text, again = false, sent, shared, files }) => ({
            id, text, again, written_at: Date.parse(at), ...(sent && { sent }), ...(shared && { shared }),
            ...(files && { files: files.map(({ words = "", ...file }) => ({ ...file, size: words.length })) })
          }));
        const answer: Record<string, unknown> = message.do === "take" ? { entries, lost: 0, unread: phone.unread, token } : {};
        if (message.do === "file") {
          const words = phone.waiting.find((e) => e.id === message.id)?.files?.find((f) => f.id === message.file)?.words;
          const end = (message.at + 1) * 8;
          Object.assign(answer, words == null ? { gone: true } : { data: btoa(words.slice(end - 8, end)), last: end >= words.length });
        }
        const byAccount = (some: Waiting[]) => {
          const ids: Record<string, string[]> = {};
          for (const { id, account = "a1" } of some) (ids[account] ??= []).push(id);
          return ids;
        };
        if (message.do === "waiting" && phone.drafts) {
          const asked = (account = "a1") => !message.account || message.account === account;
          Object.assign(answer, { entries: byAccount(phone.waiting.filter((e) => asked(e.account))), drafts: phone.drafts.filter(asked) });
        }
        if (message.do === "drop") {
          const gone = phone.waiting.filter((e) => !message.accounts.includes(e.account ?? "a1"));
          phone.waiting = phone.waiting.filter((e) => !gone.includes(e));
          Object.assign(answer, Object.fromEntries(Object.entries(byAccount(gone)).map(([account, ids]) => [account, ids.length])));
        }        queueMicrotask(() => window.aquamarineCapture?.onmessage?.({ data: JSON.stringify({ ask: message.ask, answer }) }));
      }
    };
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const prompts: string[] = [];
    // As opening the app again on the same device.
    const start = () => {
      store?.stop();
      const opened = new Store(storage, {
        // The phone app's one window keeps its id, and so its unsent changes.
        session: storage,
        fetch: (async (input: RequestInfo | URL, init: RequestInit = {}) => {
          if (String(input).endsWith("/ai/runs") && init.method === "POST") {
            atRuns.push([...opened.pages.values()].map((p) => p.body).join("\n"));
            prompts.push(JSON.parse(String(init.body)).prompt);
          }
          if (String(input).endsWith(`/journal/${UUID}/taken`) && init.method === "PUT") {
            const answer = taken();
            if (!answer) throw new TypeError("Failed to fetch");
            return Response.json({ id: UUID, written: false, page_id: null, anchor: null, left_note: false, ai_run_id: null, workflow: null, workflow_run_id: UUID, ...answer });
          }
          return ai.fetch(input, init);
        }) as typeof fetch
      });
      store = opened;
    };
    start();
    const body = (id: string) => server.state.pages.find((p: any) => p.id === id).body as string;
    return { server, phone, atRuns, prompts, storage, start, body };
  }

  const keptLists = (storage: ReturnType<typeof memoryStorage>) =>
    [...Array(storage.length).keys()].map((i) => storage.key(i)!).filter((k) => k.endsWith("|capture_to_run"));
  const settled = (phone: { waiting: Waiting[] }) => vi.waitFor(() => expect(phone.waiting).toEqual([]));

  it("goes into the note of the day it was written, at that time, in the workspace's time zone", async () => {
    const { phone, body } = await open([
      // Still 2 November in Auckland, then already the 3rd.
      { id: OTHER, at: "2026-11-02T10:30:00Z", text: "called the bank" },
      { id: UUID, at: "2026-11-02T12:05:00Z", text: "couldn't sleep" }
    ], { timezone: "Pacific/Auckland" });
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("yesterday")).toContain("**23:30** called the bank");
    expect(body("today")).toContain("**01:05** couldn't sleep");
    expect(store.captureChat.messages.map((m) => m.id)).toEqual([`c-${OTHER}`, `c-${UUID}`]);
  });

  it("is in the notes in full before the AI reads any of it, and a request is taken out again", async () => {
    const { phone, atRuns, body } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "start the weekly review workflow" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "find my lease" }
    ], { blocks: [{ type: "not_journal" }] });
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(store.captureChat.messages.filter((m) => m.leftOut)).toHaveLength(2));
    await store.flush();
    expect(atRuns).toHaveLength(2);
    expect(atRuns[0]).toContain("start the weekly review workflow");
    expect(atRuns[0]).toContain("find my lease");
    expect(body("today")).not.toMatch(/weekly review|lease/);
  });

  it.each([
    ["was written before the phone heard of it", "today", "## Journal\n\n**08:00** went for a run\n", 1],
    ["was handed out but never written", "today", "", 1],
    ["matches an entry of another minute", "today", "## Journal\n\n**07:00** went for a run\n", 2],
    ["matches an entry of another day", "yesterday", "## Journal\n\n**08:00** went for a run\n", 1]
  ])("is in the note the right number of times when it %s", async (_, note, kept, times) => {
    const { server, phone, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run", again: true }]);
    server.state.pages.find((p: any) => p.id === note).body = kept;
    await store.refresh();
    // Opened before, so its text is on this device.
    await store.loadPage(note);
    watchCapture(store);
    await settled(phone);
    await store.flush();
    expect(body("today").match(/went for a run/g)).toHaveLength(times);
  });

  it("goes into a meeting's note only when it was written during the meeting", async () => {
    const event = { id: "e1", title: "Design review", starts_at: "2026-11-03T10:00:00Z", ends_at: "2026-11-03T10:30:00Z", all_day: false, record_refs: ["aquamarine/note-m1"] };
    const { phone, body } = await open([
      { id: OTHER, at: "2026-11-02T10:10:00Z", text: "bought stamps" },
      { id: UUID, at: "2026-11-03T10:10:00Z", text: "went with the blue logo" }
    ], { events: [event] });
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("m1")).toContain("went with the blue logo");
    expect(body("m1")).not.toContain("bought stamps");
    expect(body("yesterday")).toContain("bought stamps");
  });

  it("goes after last week's entries in the note of a repeating meeting", async () => {
    const event = { id: "e1", title: "Design review", starts_at: "2026-11-03T10:00:00Z", ends_at: "2026-11-03T10:30:00Z", all_day: false, record_refs: ["aquamarine/note-m1"] };
    const { server, phone, body } = await open([{ id: UUID, at: "2026-11-03T10:10:00Z", text: "went with the blue logo" }], { events: [event] });
    server.state.pages.find((p: any) => p.id === "m1").body = "## Journal\n\n**10:20** two logos left\n";
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("m1")).toBe("## Journal\n\n**10:20** two logos left\n\n**10:10** went with the blue logo\n");
  });

  it("stays on the phone while its note's change is not kept, and is written once when it is", async () => {
    const { phone, prompts, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }]);
    const kept = vi.spyOn(store, "writesKept").mockResolvedValue(false);
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(store.captureChat.messages).toHaveLength(1));
    await vi.waitFor(() => expect(kept).toHaveBeenCalled());
    await store.captureChat.retryWaiting();
    expect(phone.waiting).toHaveLength(1);
    // A run could change the entry, which would then be written again.
    expect(prompts).toEqual([]);

    kept.mockRestore();
    phone.nudge();
    await settled(phone);
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
    await store.flush();
    expect(body("today").match(/went for a run/g)).toHaveLength(1);
  });

  it("is read by the AI once, after a restart when the app closed before its turn", async () => {
    const { phone, prompts, storage, start } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "start the weekly review workflow\n\nand - later - the lease" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "find my lease" }
    ], { blocks: [{ type: "not_journal" }] });
    // The first run never answers, so the second entry never gets its turn.
    vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(prompts).toEqual(["start the weekly review workflow\n\nand - later - the lease"]));
    await store.flush();
    expect(keptLists(storage)).toHaveLength(1);
    expect(storage.getItem(keptLists(storage)[0])).not.toMatch(/lease|review/);

    start();
    watchCapture(store);
    await store.refresh();
    // The first run's result is fetched, and only the second entry is sent.
    await vi.waitFor(() => expect(store.captureChat.messages.filter((m) => m.leftOut)).toHaveLength(2));
    expect(prompts.slice(1)).toEqual(["find my lease"]);

    start();
    watchCapture(store);
    await store.refresh();
    await store.captureChat.retryWaiting();
    expect(prompts).toHaveLength(2);
  });

  it("is read by the AI when it was already in its note but the phone never heard so", async () => {
    const { server, phone, prompts } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run", again: true }]);
    server.state.pages.find((p: any) => p.id === "today").body = "## Journal\n\n**08:00** went for a run\n";
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
  });

  it("is not read by the AI after signing out", async () => {
    const { phone, storage } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }]);
    vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.signOut();
    expect(keptLists(storage)).toEqual([]);
  });

  it.each([
    ["refused before a run was made", new ApiError(429, "Too many requests"), ["went for a run", "find my lease"]],
    ["lost without an answer", new ApiError(0, "Couldn't reach the server"), ["find my lease"]]
  ])("waits for the next sync, as do the entries after it, when its request is %s", async (_, error, later) => {
    const { phone, prompts } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "find my lease" }
    ]);
    const asked = vi.spyOn(store.api, "aiRun").mockRejectedValueOnce(error);
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));
    expect(prompts).toEqual([]);

    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toEqual(later));
  });

  it("doesn't keep the entries after it from the AI when the server never accepts it", async () => {
    const { phone, prompts } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "find my lease" }
    ]);
    const ask = store.api.aiRun.bind(store.api);
    const asked = vi.spyOn(store.api, "aiRun").mockImplementation(async (...request) => {
      if (JSON.stringify(request).includes("went for a run")) throw new ApiError(422, "Prompt can't be read");
      return ask(...request);
    });
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await new Promise((r) => setTimeout(r, 20));

    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toEqual(["find my lease"]));
  });

  it("stays listed while AI is off, and the checkbox lines after it become tasks", async () => {
    const { server, phone, storage, start } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "- [ ] Sign the lease" }
    ]);
    const reading = vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(reading).toHaveBeenCalled());
    await store.flush();

    server.me.user.ai_enabled = false;
    start();
    vi.spyOn(store.api, "aiRunStatus").mockRejectedValue(new ApiError(403, "AI is turned off"));
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect([...store.tasks.values()].map((t) => t.title)).toContain("Sign the lease"));
    expect(JSON.parse(storage.getItem(keptLists(storage)[0])!)).toMatchObject({ running: [{ id: `c-${UUID}` }], waiting: [] });
  });

  it("dismisses the lines whose tasks Undo deleted, in the note of each entry", async () => {
    clearUndo();
    const { server, phone } = await open([
      { id: UUID, at: "2026-11-02T08:00:00Z", text: "tired\n- [ ] Sign the lease" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "slept in\n[ ] buy milk" }
    ]);
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Added 2 tasks"));
    await undoLast();
    await store.flush();
    expect(server.state.tasks.filter((t: any) => t.source_anchor)).toEqual([]);
    await vi.waitFor(() => expect(server.state.decisions.map((d: any) => [d.page_id, d.kind, d.decision, d.data.text])).toEqual([
      [YESTERDAY.id, "task", "dismissed", "Sign the lease"],
      [TODAY.id, "task", "dismissed", "buy milk"]
    ]));
  });

  // `sent`: whether the server ever had each task. One that it had goes by its
  // id, any other as null.
  it.each([
    ["", [true, true], false],
    [" after a restart", [true, true], true],
    // The first one's create was tried, so it is still sent, and deleted after.
    [" when the server was lost before it had them", [true, false], false],
    [" after a restart when the server was lost before it had them", [true, false], true]
  ])("still names the tasks that Undo deleted when a phone entry's run is tried again%s", async (_, sent, restarted) => {
    clearUndo();
    const reached = sent.every(Boolean);
    const { server, phone, prompts, start } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "slept in\n[ ] buy milk\n[ ] pay rent" }]);
    if (reached) vi.spyOn(store.api, "aiRun").mockRejectedValueOnce(new ApiError(429, "Too many requests"));
    const lost = reached ? null : vi.spyOn(store.api, "capture").mockRejectedValue(new ApiError(0, "Couldn't reach the server"));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Added 2 tasks"));
    await undoLast();
    expect(prompts).toEqual([]);
    expect(await store.writesKept()).toBe(true);

    lost?.mockRestore();
    if (restarted) start();
    const asked = vi.spyOn(store.api, "aiRun");
    if (restarted) watchCapture(store);
    await store.refresh();
    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    await store.flush();
    expect(asked.mock.calls[0][1]).toMatchObject({ quick_task_ids: sent.map((had) => (had ? expect.any(String) : null)) });
    expect(server.state.tasks.filter((t: any) => t.source_anchor)).toEqual([]);
  });

  // `again`: the server is lost once more after the restart.
  it.each([["", false], [", and the server is lost again", true]])("names every task when the app restarts after only the first of a phone entry's creates was sent%s", async (_, again) => {
    const { server, phone, prompts, start, storage } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "slept in\n[ ] buy milk\n[ ] pay rent" }]);
    // The copy of the records, which has the ids that the server gave, is not kept.
    const { setItem } = storage;
    storage.setItem = (key: string, value: string) => {
      if (key.startsWith("snapshot:")) throw new Error("The storage is full");
      return setItem(key, value);
    };
    const loseSecond = () => {
      const capture = store.api.capture.bind(store.api);
      return vi.spyOn(store.api, "capture").mockImplementation(async (text, ...rest) => {
        if (text === "pay rent") throw new ApiError(0, "Couldn't reach the server");
        return capture(text, ...rest);
      });
    };
    let lost = loseSecond();
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(lost).toHaveBeenCalledTimes(2));
    await store.captureChat.retryWaiting();
    expect(await store.writesKept()).toBe(true);

    start();
    if (again) lost = loseSecond();
    const asked = vi.spyOn(store.api, "aiRun");
    watchCapture(store);
    await store.refresh();
    await store.captureChat.retryWaiting();
    if (again) {
      expect(prompts).toEqual([]);
      lost.mockRestore();
      await store.refresh();
      await store.captureChat.retryWaiting();
    }
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const made = server.state.tasks.filter((t: any) => t.source_anchor);
    expect(made).toMatchObject([{ title: "buy milk" }, { title: "pay rent" }]);
    expect(asked.mock.calls[0][1]).toMatchObject({ quick_task_ids: made.map((t: any) => t.id) });
  });

  it("names a phone entry's task and subtasks in their lines' order when the app restarts before the server had them all", async () => {
    const text = "slept in\n- [ ] pack the craft box\n  - [ ] glue sticks\n- [ ] buy milk";
    const { server, phone, prompts, start } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text }]);
    const lost = vi.spyOn(store.api, "createTask").mockRejectedValue(new ApiError(0, "Couldn't reach the server"));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(lost).toHaveBeenCalled());
    await store.captureChat.retryWaiting();
    expect(prompts).toEqual([]);
    expect(await store.writesKept()).toBe(true);

    start();
    const asked = vi.spyOn(store.api, "aiRun");
    watchCapture(store);
    await store.refresh();
    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const id = (title: string) => server.state.tasks.find((t: any) => t.title === title)?.id;
    expect(server.state.tasks.filter((t: any) => t.source_anchor)).toHaveLength(3);
    expect(server.state.tasks.find((t: any) => t.title === "glue sticks").parent_id).toBe(id("pack the craft box"));
    expect(asked.mock.calls[0][1]).toMatchObject({ quick_task_ids: [id("pack the craft box"), id("glue sticks"), id("buy milk")] });
  });

  it.each([["on", true], ["off", false]])("becomes a task and its subtask once its workspace is open again when the person switched while its lines were read, with the AI %s", async (_, ai) => {
    const { server, phone } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "slept in\n- [ ] pack the craft box\n  - [ ] glue sticks" }], { ai });
    let load!: () => void;
    const loaded = new Promise<void>((done) => { load = done; });
    const asked = vi.fn(() => loaded);
    // Its own import runs at the same time, and vitest mocks only one of two.
    vi.spyOn(store.captureChat as unknown as { takeBackUndone: () => void }, "takeBackUndone").mockImplementation(() => {});
    vi.doMock("../src/quick_tasks", async (actual) => {
      await asked();
      return actual();
    });
    onTestFinished(() => { vi.doUnmock("../src/quick_tasks"); });
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await store.switchWorkspace("a2");
    load();
    await store.captureChat.retryWaiting();
    await store.flush();
    const made = () => server.state.tasks.filter((t: any) => t.source_anchor);
    expect(made()).toEqual([]);

    await store.switchWorkspace("a1");
    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(made()).toHaveLength(2));
    await store.captureChat.retryWaiting();
    await store.flush();
    const [box, glue] = made();
    expect([box, glue]).toMatchObject([{ title: "pack the craft box" }, { title: "glue sticks", parent_id: box.id }]);
    expect(made()).toHaveLength(2);
  });

  it.each([["", false], [" after a restart", true]])("names the task that Redo made when a phone entry's run is tried again%s", async (_, restarted) => {
    clearUndo();
    const { server, phone, prompts, start } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "slept in\n[ ] buy milk" }]);
    let asked = vi.spyOn(store.api, "aiRun").mockRejectedValueOnce(new ApiError(429, "Too many requests"));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Added 1 task"));
    await undoLast();
    await redoLast();
    if (restarted) {
      await store.flush();
      expect(await store.writesKept()).toBe(true);
      start();
      asked = vi.spyOn(store.api, "aiRun");
      watchCapture(store);
      await store.refresh();
    }
    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toHaveLength(1));
    const made = server.state.tasks.filter((t: any) => t.source_anchor);
    expect(made).toMatchObject([{ title: "buy milk" }]);
    expect(asked.mock.lastCall![1]).toMatchObject({ quick_task_ids: [made[0].id] });
  });

  it("makes no task again that Undo deleted when AI is off by the time its phone entry is tried again", async () => {
    clearUndo();
    const { server, phone, start, storage } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "slept in\n[ ] buy milk" }]);
    vi.spyOn(store.api, "aiRun").mockRejectedValueOnce(new ApiError(429, "Too many requests"));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("Added 1 task"));
    await undoLast();
    await store.flush();
    expect(await store.writesKept()).toBe(true);

    server.me.user.ai_enabled = false;
    start();
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(JSON.parse(storage.getItem(keptLists(storage)[0])!).waiting).toEqual([]));
    await store.flush();
    expect(server.state.tasks.filter((t: any) => t.source_anchor)).toEqual([]);
  });

  it("waits when an encrypted workspace's AI settings can't be fetched", async () => {
    const { phone, prompts } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }]);
    const refused = vi.spyOn(store.api, "aiRun").mockRejectedValue(new ApiError(429, "Too many requests"));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(refused).toHaveBeenCalled());
    await store.captureChat.retryWaiting();
    refused.mockRestore();

    const keys = keysFor(store);
    const encrypted = vi.spyOn(keys, "encrypted").mockReturnValue(true);
    vi.spyOn(keys, "ready").mockResolvedValue(undefined as never);
    const settings = vi.spyOn(store.api, "aiSettings").mockRejectedValue(new ApiError(0, "Couldn't reach the server"));
    await store.captureChat.retryWaiting();
    expect(settings).toHaveBeenCalled();
    encrypted.mockReturnValue(false);
    await store.captureChat.retryWaiting();
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
  });

  // Each kept list is one the app may have closed on.
  it.each(["while the AI was reading", "before its links were listed as saved", "after it was filed"])("has the AI's links and its filing once when the app closed %s", async (closed) => {
    const filing = { type: "filing", anchor: null, kind: "note", destination_id: null, title: "Dragon heist", confidence: 0.9, reason: "" };
    const reading = closed === "while the AI was reading";
    const noted = closed === "before its links were listed as saved";
    const { server, phone, prompts, storage, start, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "the dragon steals the crown" }],
      { blocks: [{ type: "journal", links: [{ words: "dragon", record: "aquamarine/note-m1" }] }, ...(noted ? [] : [filing])] });
    const lists: string[] = [];
    const setItem = storage.setItem;
    storage.setItem = (key: string, value: string) => {
      if (key.endsWith("|capture_to_run")) lists.push(value);
      return setItem(key, value);
    };
    if (reading) vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    const running = (filed: boolean) => lists.find((l) => JSON.parse(l).running.some((r: { filed?: true }) => !!r.filed === filed));
    await vi.waitFor(() => expect(running(!reading && !noted)).toBeTruthy());
    if (!reading) await vi.waitFor(() => expect(JSON.parse(lists.at(-1)!).running).toEqual([]));
    await store.flush();
    if (!reading) setItem(keptLists(storage)[0], running(!noted)!);

    start();
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(JSON.parse(storage.getItem(keptLists(storage)[0])!).running).toEqual([]));
    await store.flush();
    expect(prompts).toHaveLength(1);
    expect(body("today")).toMatch(/^## Journal\n\n\*\*08:00\*\* the \[\[Design review\|dragon\]\] steals the crown\n$/);
    expect(server.state.pages.filter((p: any) => p.title === "Dragon heist")).toHaveLength(noted ? 0 : 1);
  });

  it("is written once when the phone hands it over again after it was edited in the note", async () => {
    const entry = { id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" };
    const { server, phone, start, body } = await open([entry]);
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.captureChat.retryWaiting();
    await store.flush();
    const note = server.state.pages.find((p: any) => p.id === "today");
    note.body = note.body.replace("went for a run", "went for a long run");

    phone.waiting = [{ ...entry, again: true }];
    start();
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("today").match(/went for a/g)).toHaveLength(1);
  });

  const uploaded = (server: { state: { attachments: any[] } }) => server.state.attachments.map((a) => [a.id, a.name, a.content_type, new TextDecoder().decode(a.bytes)]);

  it("has the files shared with it above its words, and the AI gets the words only, also after a restart", async () => {
    const { server, phone, prompts, start, body } = await open([
      { id: OTHER, at: "2026-11-03T08:00:00Z", text: "went for a run" },
      { id: UUID, at: "2026-11-03T09:00:00Z", text: "signed today", files: [PHOTO, PDF] }
    ]);
    // The first entry's run never answers, so the AI doesn't get to the second.
    vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
    await store.flush();
    expect(uploaded(server)).toEqual([[PHOTO.id, PHOTO.name, PHOTO.type, PHOTO.words], [PDF.id, PDF.name, PDF.type, PDF.words]]);
    expect(body("today")).toContain("**09:00** ![[Lease page 1.jpg]]\n[[lease.pdf]]\nsigned today");

    start();
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run", "signed today"]));
  });

  // The fake server has no such workflow, so a start by itself leaves an error.
  const REQUEST = [{ type: "not_journal" }, { type: "workflow", id: "w1", name: "Weekly review" }];
  const waitsForRun = { id: "w1", name: "Weekly review", runId: UUID, state: "ask" };
  const asked = () => store.captureChat.messages.find((m) => m.id === `c-${UUID}`)?.workflow;
  const request: Waiting = { id: UUID, at: "2026-11-03T09:00:00Z", text: "start the weekly review" };

  it.each([
    ["starts the workflow it asks for", {}, { ...waitsForRun, error: "That workflow was deleted." }],
    ["with text from another app waits for Run", { shared: true as const }, waitsForRun],
    ["with a file and text from another app waits for Run", { shared: true as const, files: [PHOTO] }, waitsForRun]
  ])("%s", async (_, more, workflow) => {
    await open([{ ...request, ...more }], { blocks: REQUEST });
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(asked()).toEqual(workflow));
  });

  it("with text from another app waits for Run when the app closed before its turn", async () => {
    const { phone, prompts, start } = await open([{ id: OTHER, at: "2026-11-03T08:00:00Z", text: "went for a run" }, { ...request, shared: true }], { blocks: REQUEST });
    vi.spyOn(store.api, "aiRunStatus").mockReturnValue(new Promise(() => {}));
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
    await store.flush();

    start();
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(asked()).toEqual(waitsForRun));
  });

  it("is not read by the AI when it has files and no words", async () => {
    const { phone, prompts, storage, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "", files: [PHOTO] }]);
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await vi.waitFor(() => expect(JSON.parse(storage.getItem(keptLists(storage)[0])!)).toMatchObject({ waiting: [], asked: [`c-${UUID}`] }));
    await store.flush();
    expect(body("today")).toContain("**08:00** ![[Lease page 1.jpg]]");
    expect(prompts).toEqual([]);
  });

  it("has its file once when the phone hands it over again", async () => {
    const entry = { id: UUID, at: "2026-11-03T08:00:00Z", text: "signed today", files: [PHOTO] };
    const { server, phone, start, body } = await open([entry]);
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();

    phone.waiting = [{ ...entry, again: true }];
    start();
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(uploaded(server)).toHaveLength(1);
    expect(body("today").match(/Lease page 1/g)).toHaveLength(1);
  });

  it("stays on the phone with its files while they can't be uploaded, and other text doesn't wait for it", async () => {
    const { server, phone, body } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "signed today", files: [PHOTO] },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "went for a run" }
    ]);
    server.state.uploadsUnreachable = true;
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(phone.waiting.map((e) => e.id)).toEqual([UUID]));
    await store.flush();
    expect(body("today")).toContain("went for a run");
    expect(body("today")).not.toContain("signed today");

    server.state.uploadsUnreachable = false;
    vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("today")).toContain("![[Lease page 1.jpg]]\nsigned today");
  });

  it("stops leaving its workspace until it is in the notes", async () => {
    const { server, phone, body } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "signed today", files: [PHOTO] },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "club dinner", account: "a2" }
    ]);
    server.state.members.find((m: any) => m.you).role = "member";
    server.state.uploadsUnreachable = true;
    watchCapture(store);
    await store.refresh();
    // Offline is no refusal, so a second try deletes nothing either.
    for (let i = 0; i < 2; i++) {
      await expect(store.leaveMembership(false, await store.unsendable(false))).rejects.toThrow("1 entry from the phone's box isn't in your notes yet. Try again once it is.");
    }

    server.state.uploadsUnreachable = false;
    vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
    await store.refresh();
    await vi.waitFor(() => expect(phone.waiting.map((e) => e.id)).toEqual([OTHER]));
    phone.drafts = ["a1"];
    await expect(store.leaveMembership()).rejects.toThrow("The phone's box has files you haven't saved. Save or clear them there, then try again.");
    phone.drafts = ["a2"];
    await store.leaveMembership();
    expect(body("today")).toContain("signed today");
  });

  it("that the server refuses is deleted with the workspace once the person was told", async () => {
    const { server, phone } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "signed today", files: [PHOTO] },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "club dinner", account: "a2" }
    ]);
    server.state.members.find((m: any) => m.you).role = "member";
    const { fetch } = server;
    let tries = 0;
    server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (init.method !== "POST" || !new URL(String(url)).pathname.endsWith("/attachments")) return fetch(url, init);
      tries++;
      return Response.json({ error: "The workspace is full.", used: 5 * 1024 ** 3, limit: 5 * 1024 ** 3 }, { status: 413 });
    };
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(tries).toBe(1));
    await vi.waitFor(() => expect(document.body.textContent).toContain("Files from the phone's box are not in your notes yet"));
    await expect(store.leaveMembership()).rejects.toThrow("1 entry from the phone's box couldn't be added to your notes. Try again to delete it too.");
    expect(store.accountId).toBe("a1");
    phone.waiting = phone.waiting.filter((e) => e.id === UUID);
    const { pending } = await store.requestCode("ada@example.com");
    await store.switchWorkspace("a2");
    await expect(store.deleteAccount(SIGN_IN_CODE, pending)).rejects.toThrow("1 entry from the phone's box couldn't be added to the notes of Personal. Try again to delete it too.");
    expect(alsoDeleted(await store.unsendable(true))).toBe("1 entry from the phone's box couldn't be added to the notes of Personal, so it's deleted too.");
    await store.switchWorkspace("a1");
    phone.waiting.push({ id: OTHER, at: "2026-11-03T09:00:00Z", text: "club dinner", account: "a2" });

    const unsendable = await store.unsendable(false);
    expect(alsoDeleted(unsendable)).toBe("1 entry from the phone's box couldn't be added to your notes, so it's deleted too.");
    await store.leaveMembership(false, unsendable);
    expect(phone.waiting.map((e) => e.id)).toEqual([OTHER]);
  });

  it("that this device has no key to add is deleted once the server confirms that and the person was told", async () => {
    const { server, phone } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }]);
    server.state.members.find((m: any) => m.you).role = "member";
    await store.refresh();
    await encryptPages(server, store, "");
    const approved = server.state.identity!;
    server.state.identity = { ...approved, grant: null, devices: approved.devices.map((d: object) => ({ ...d, approved: false })) };
    const keys = keysFor(store);
    await keys.ready(true);
    const { fetch } = server;
    server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (new URL(String(url)).pathname.endsWith("/extensions")) throw new TypeError("Failed to fetch");
      return fetch(url, init);
    };
    await keys.ready(true);
    watchCapture(store);
    await vi.waitFor(() => expect(document.body.textContent).toContain("Text from the phone's box is not in your notes yet"));
    // The keys are the last ones the server gave, so a new one may exist.
    for (let i = 0; i < 2; i++) {
      await expect(store.leaveMembership(false, await store.unsendable(false))).rejects.toThrow("1 entry from the phone's box isn't in your notes yet. Try again once it is.");
    }

    server.fetch = fetch;
    vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
    await store.refresh();
    await vi.waitFor(() => expect(store.phone!.refused.has(UUID)).toBe(true));
    await expect(store.leaveMembership()).rejects.toThrow("1 entry from the phone's box couldn't be added to your notes. Try again to delete it too.");
    await store.leaveMembership(false, await store.unsendable(false));
    expect(phone.waiting).toEqual([]);
  });

  it("that the phone may open again later is deleted only once the person was told, and goes in when it can", async () => {
    const { server, phone, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }, { id: OTHER, at: "2026-11-03T09:00:00Z", text: "" }]);
    server.state.members.find((m: any) => m.you).role = "member";
    phone.unread = [UUID, OTHER];
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(store.phone!.refused.size).toBe(2));
    await expect(store.leaveMembership()).rejects.toThrow("2 entries from the phone's box couldn't be added to your notes. Try again to delete them too.");
    expect(phone.sent.filter((m) => m.do === "forget")).toEqual([]);

    phone.unread = [OTHER];
    vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
    await store.refresh();
    await vi.waitFor(() => expect(phone.waiting.map((e) => e.id)).toEqual([OTHER]));
    expect(body("today")).toContain("went for a run");
    const unsendable = await store.unsendable(false);
    expect(alsoDeleted(unsendable)).toBe("1 entry from the phone's box couldn't be added to your notes, so it's deleted too.");
    await store.leaveMembership(false, unsendable);
    expect(phone.waiting).toEqual([]);
  });

  it.each(["leaving", "deleting the account"])("stops %s when it is written while the changes are sent", async (what) => {
    const { server, phone, body } = await open([]);
    server.state.members.find((m: any) => m.you).role = "member";
    const { fetch } = server;
    let written = false;
    server.fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      if (init.method === "PATCH" && !written) {
        written = true;
        phone.waiting.push({ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" });
      }
      return fetch(url, init);
    };
    watchCapture(store);
    await store.refresh();
    const { pending } = await store.requestCode("ada@example.com");
    const go = () => (what === "leaving" ? store.leaveMembership() : store.deleteAccount(SIGN_IN_CODE, pending));
    // Asked just before the change goes out.
    void store.updateTask("t1", { title: "Buy oat milk" });
    await expect(go()).rejects.toThrow("1 entry from the phone's box isn't in your notes yet. Try again once it is.");
    expect(phone.waiting).toHaveLength(1);
    expect(server.state.accountDeleted).toBe(false);

    phone.nudge();
    vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
    await store.refresh();
    await settled(phone);
    await go();
    expect(body("today")).toContain("went for a run");
  });

  it("stops an account deletion from any workspace, as does a phone that can't say what waits", async () => {
    const { server, phone } = await open([{ id: OTHER, at: "2026-11-03T09:00:00Z", text: "club dinner", account: "a2" }]);
    watchCapture(store);
    await store.refresh();
    const { pending } = await store.requestCode("ada@example.com");
    const deletion = () => store.deleteAccount(SIGN_IN_CODE, pending);
    await expect(deletion()).rejects.toThrow("1 entry from the phone's box isn't in the notes of Club yet. Open that workspace to add it.");
    phone.waiting = [];
    phone.drafts = ["a2"];
    await expect(deletion()).rejects.toThrow("The phone's box has files for Club you haven't saved. Open that workspace, then save or clear them in the box.");
    phone.drafts = null;
    await expect(deletion()).rejects.toThrow("This device couldn't check for files that haven't uploaded yet. Restart Aquamarine, then try again.");
    expect(server.state.accountDeleted).toBe(false);
  });

  it.each([
    ["the phone can't read", [{ ...PHOTO, words: undefined }, PDF], null, "**08:00** [[lease.pdf]]\nsigned today"],
    ["the server finds too large", [PHOTO], "Files can be at most 25 MB", "**08:00** signed today"]
  ])("goes in without a file that %s, and the person is told which", async (_, shared, refusal, written) => {
    const { server, phone, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "signed today", files: shared as Shared[] }]);
    server.state.refuseUploads = refusal;
    watchCapture(store);
    await store.refresh();
    await settled(phone);
    await store.flush();
    expect(body("today")).toContain(written);
    expect(document.body.textContent).toContain("Not added from the phone's box: Lease page 1.jpg.");
  });

  describe("that the phone may have sent to the server", () => {
    const entry: Waiting = { id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run", sent: true };
    const written = { written: true, page_id: "today", anchor: "08:00" };
    const note = "## Journal\n\n**08:00** went for a run\n";

    // The server's half is the contract case journal/taken-by-the-app.
    it("is written once by the app when the answer that it writes it was lost", async () => {
      let lost = true;
      const { phone, start, body } = await open([entry], { taken: () => (lost ? null : {}) });
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(phone.sent.filter((m) => m.do === "take")).toHaveLength(1));
      await store.captureChat.retryWaiting();
      await store.flush();
      expect(phone.waiting).toHaveLength(1);
      expect(body("today")).toBe("");

      lost = false;
      phone.waiting = [{ ...entry, again: true }];
      start();
      watchCapture(store);
      await store.refresh();
      await settled(phone);
      await store.flush();
      expect(body("today")).toBe(note);
    });

    it("is said to wait when the app is opened offline", async () => {
      const { phone } = await open([entry, { id: OTHER, at: "2026-11-03T09:00:00Z", text: "signed today", files: [PHOTO] }]);
      await store.refresh();
      store.offline = true;
      watchCapture(store);
      await vi.waitFor(() => expect(document.querySelector("#note")?.textContent).toContain("2 entries from the phone's box will show in your notes once you're online"));
      expect(phone.waiting).toHaveLength(2);
    });

    it("is read by the AI once when the server wrote it and no run read it", async () => {
      const { server, phone, prompts, body } = await open([entry], { taken: () => written });
      await store.refresh();
      // The copy on this device is from before the entry.
      await store.loadPage("today");
      server.state.pages.find((p: any) => p.id === "today").body = note;
      watchCapture(store);
      await settled(phone);
      await vi.waitFor(() => expect(prompts).toEqual(["went for a run"]));
      await store.flush();
      expect(body("today")).toBe(note);
    });

    it("waits for Run when it has text from another app and the server wrote it without the AI", async () => {
      const { server, phone } = await open([{ ...request, sent: true, shared: true }], { blocks: REQUEST, taken: () => ({ ...written, anchor: "09:00" }) });
      server.state.pages.find((p: any) => p.id === "today").body = "## Journal\n\n**09:00** start the weekly review\n";
      watchCapture(store);
      await store.refresh();
      await settled(phone);
      await vi.waitFor(() => expect(asked()).toEqual(waitsForRun));
    });

    // An entry of an encrypted workspace, which the server only has its AI
    // read. Its half is the contract case capture_requests/an-entry-of-an-encrypted-workspace.
    describe("to be read there and written here", () => {
      const only = { ai_run_id: "r1", workflow_run_id: OTHER };
      const runIs = (patch: object) => {
        const status = store.api.aiRunStatus.bind(store.api);
        // The run keeps no words of an encrypted note.
        return vi.spyOn(store.api, "aiRunStatus").mockImplementation(async (id) => ({ ...await status(id), prompt: "", ...patch }));
      };

      it("stays on the phone until the run has ended, then is written and not read again", async () => {
        const { phone, prompts, body } = await open([entry], { taken: () => only });
        const state = { status: "running" };
        const run = runIs(state);
        watchCapture(store);
        await store.refresh();
        await vi.waitFor(() => expect(run).toHaveBeenCalled());
        await store.flush();
        expect(phone.waiting).toHaveLength(1);
        expect(body("today")).toBe("");

        state.status = "done";
        await vi.waitFor(() => expect(phone.waiting).toEqual([]), { timeout: 5000 });
        await store.captureChat.retryWaiting();
        await store.flush();
        expect(body("today")).toBe(note);
        expect(prompts).toEqual([]);
      });

      it("is written though AI was turned off after the server took it", async () => {
        const { phone, body } = await open([entry], { taken: () => only, ai: false });
        const run = vi.spyOn(store.api, "aiRunStatus").mockRejectedValue(new ApiError(403, "AI is turned off"));
        watchCapture(store);
        await store.refresh();
        await vi.waitFor(() => expect(run).toHaveBeenCalled());
        await settled(phone);
        await store.flush();
        expect(body("today")).toBe(note);
      });

      it("is linked with the task the run made from it", async () => {
        const { server, phone } = await open([entry], { taken: () => only });
        const task = { id: "t1", title: "Buy running shoes", status: "inbox", position: 1, tags: [], page_id: null, source_anchor: null };
        server.state.tasks.push(task);
        runIs({ actions: [{ id: "x1", tool: "tasks_create", status: "applied", arguments: { title: task.title }, created_id: "t1" }] });
        watchCapture(store);
        await store.refresh();
        await settled(phone);
        await vi.waitFor(() => expect(store.tasks.get("t1")).toMatchObject({ page_id: "today", source_anchor: "08:00" }));
      });

      it("shows its words with the workflow it asked for, and Keep it there writes them", async () => {
        const { phone, body } = await open([entry], {
          blocks: [{ type: "not_journal" }, { type: "workflow", id: "w1", name: "Weekly review" }],
          taken: () => ({ ...only, left_note: true, workflow: "started" })
        });
        runIs({});
        watchCapture(store);
        await store.refresh();
        await settled(phone);
        const shown = () => store.captureChat.messages.map((m) => [m.text, m.leftOut, m.workflow?.state]);
        await vi.waitFor(() => expect(shown()).toEqual([[entry.text, true, "started"]]));
        await store.flush();
        expect(body("today")).toBe("");
        await store.captureChat.keep(`c-${UUID}`);
        await store.flush();
        expect(body("today")).toBe(note);
      });

      it.each([
        ["only offers Run for a workflow that waits", "asks", [["", false, "ask"]]],
        ["shows nothing of a workflow that has started", "started", []]
      ])("after a reload, when its words are gone, %s", async (_, workflow, after) => {
        const { phone, start } = await open([entry], {
          blocks: [{ type: "not_journal" }, { type: "workflow", id: "w1", name: "Weekly review" }],
          taken: () => ({ ...only, left_note: true, workflow })
        });
        const openApp = async () => {
          runIs({});
          watchCapture(store);
          await store.refresh();
        };
        const shown = () => store.captureChat.messages.map((m) => [m.text, m.leftOut, m.workflow?.state]);
        await openApp();
        await settled(phone);
        await vi.waitFor(() => expect(shown()).toHaveLength(1));
        await store.flush();

        start();
        const taken = vi.spyOn(store.api, "takeJournalEntry");
        await openApp();
        await vi.waitFor(() => expect(taken).toHaveBeenCalled());
        await taken.mock.results[0]!.value;
        await new Promise((r) => setTimeout(r, 20));
        expect(shown()).toEqual(after);
      });
    });

    // The server took the request out of the note, so only the run has its
    // words, and an entry sent later in the same minute has its time.
    const coffee = "## Journal\n\n**08:00** had coffee with Sam\n";
    async function requested(answer: () => object) {
      const opened = await open([entry], {
        blocks: [{ type: "not_journal" }, { type: "workflow", id: "w1", name: "Weekly review" }],
        taken: () => ({ ...written, left_note: true, ai_run_id: "r1", workflow_run_id: OTHER, ...answer() })
      });
      opened.server.state.pages.find((p: any) => p.id === "today").body = coffee;
      const openApp = async () => {
        const status = store.api.aiRunStatus.bind(store.api);
        vi.spyOn(store.api, "aiRunStatus").mockImplementation(async (id) => ({ ...await status(id), prompt: entry.text }));
        watchCapture(store);
        await store.refresh();
      };
      await openApp();
      await settled(opened.phone);
      await vi.waitFor(() => expect(JSON.parse(opened.storage.getItem(keptLists(opened.storage)[0])!).running).toEqual([]));
      await store.flush();
      const shown = () => store.captureChat.messages.map((m) => [m.text, m.leftOut, m.workflow?.state]);
      return { ...opened, openApp, shown };
    }

    it.each([
      ["started", "started", "started"],
      ["starts by itself", "queued", "queued"],
      ["waits for Run", "asks", "ask"],
      ["was not saved", null, "ask"],
      ["was dismissed", "answered", undefined]
    ])("shows its words with the workflow it asked for when that %s, and Keep it there writes them back", async (_, workflow, state) => {
      const { prompts, body, shown } = await requested(() => ({ workflow }));
      expect(shown()).toEqual([[entry.text, true, state]]);
      expect(prompts).toEqual([]);
      expect(body("today")).toBe(coffee);

      store.captureChat.workflowAnswered(OTHER, true);
      expect(shown()).toEqual([[entry.text, true, state && "started"]]);
      await store.captureChat.keep(`c-${UUID}`);
      await store.flush();
      expect(body("today")).toContain("had coffee with Sam");
      expect(body("today")).toContain("went for a run");
    });

    it("stays in the tray after a reload until Keep it there, and says when its workflow no longer waits to start", async () => {
      let workflow = "queued";
      const { start, openApp, shown } = await requested(() => ({ workflow }));
      expect(shown()).toEqual([[entry.text, true, "queued"]]);
      workflow = "asks";
      await store.captureChat.retryWaiting();
      await vi.waitFor(() => expect(shown()).toEqual([[entry.text, true, "ask"]]));

      start();
      await openApp();
      await vi.waitFor(() => expect(shown()).toEqual([[entry.text, true, "ask"]]));
      await store.captureChat.keep(`c-${UUID}`);
      await store.flush();

      start();
      await openApp();
      await store.captureChat.retryWaiting();
      expect(shown()).toEqual([]);
    });
  });

  it("is taken only into the workspace it was written for", async () => {
    const { phone, body } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "club dinner", account: "a2" }]);
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(phone.sent.some((m) => m.do === "take")).toBe(true));
    await store.flush();
    expect(phone.waiting).toHaveLength(1);
    expect(body("today")).toBe("");
  });

  it("is not reported as written when the workspace changes while it is taken in", async () => {
    const { phone } = await open([{ id: UUID, at: "2026-11-03T08:00:00Z", text: "went for a run" }]);
    const writesKept = store.writesKept.bind(store);
    vi.spyOn(store, "writesKept").mockImplementationOnce(async () => {
      await store.switchWorkspace("a2");
      return writesKept();
    });
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(phone.sent.some((m) => m.do === "take" && m.account === "a1")).toBe(true));
    await vi.waitFor(() => expect(store.accountId).toBe("a2"));
    await store.flush();
    expect(phone.sent.some((m) => m.do === "taken")).toBe(false);
  });

  it("is deleted, and said to be, once the person can no longer open its workspace", async () => {
    const { phone } = await open([
      { id: UUID, at: "2026-11-03T08:00:00Z", text: "club dinner", account: "a2" },
      { id: OTHER, at: "2026-11-03T09:00:00Z", text: "old club dinner", account: "a3" }
    ]);
    const said: string[] = [];
    store.addEventListener("refused", (e) => said.push((e as CustomEvent<string>).detail));
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(said).toEqual(["1 unsent change for a workspace was dropped because you no longer have access."]));
    expect(phone.waiting.map((e) => e.id)).toEqual([UUID]);
  });

  it("is written for the workspace that is open, and for nobody after signing out", async () => {
    const { phone } = await open([]);
    const targets = () => phone.sent.filter((m) => m.do === "target");
    watchCapture(store);
    await store.refresh();
    await vi.waitFor(() => expect(targets().at(-1)).toEqual(
      { do: "target", eink: false, server: "https://s", account: "a1", user: "u1", name: "Personal", several: true, encrypted: false, reader: "" }
    ));
    await store.signOut();
    await vi.waitFor(() => expect(targets().at(-1)).toEqual({ do: "target", eink: false }));
  });

  describe("the provider the box names", () => {
    const provider = { id: "p1", name: "Home model", kind: "openai", base_url: null, endpoint: "https://m", model: "m", selected: false, key_set: true, key_hint: null };
    const claude = { ...provider, id: "p2", name: "Anthropic", selected: true };
    const named = (phone: { sent: any[] }) => phone.sent.filter((m) => m.do === "target").at(-1).reader;

    it("is the one that reads entries, also after it is changed in Settings", async () => {
      const { phone } = await open([], { providers: [provider, claude] });
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(named(phone)).toBe("Anthropic"));
      store.phone!.reads({ ...await store.api.aiSettings(), providers: [{ ...claude, name: "Claude at work" }] as AiProvider[] });
      await vi.waitFor(() => expect(named(phone)).toBe("Claude at work"));
    });

    it.each([
      ["AI is off", [claude], false],
      ["there is no provider", [], true],
      ["the model is on another device", [{ ...claude, local: true }], true]
    ])("is none when %s", async (_, providers, ai) => {
      const { phone } = await open([], { providers, ai });
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(named(phone)).toBe(""));
      expect(phone.sent.some((m) => m.reader)).toBe(false);
    });
  });

  describe("the token the phone sends with", () => {
    const tokens = (phone: { sent: any[] }) => phone.sent.filter((m) => m.do === "token");

    it("is made when the phone has none, and again after a sync when the server couldn't be reached", async () => {
      const { phone } = await open([], { token: false });
      const made = vi.spyOn(store.api, "captureToken")
        .mockRejectedValueOnce(new ApiError(0, "Couldn't reach the server"))
        .mockResolvedValue({ token: "send-only" });
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(made).toHaveBeenCalledTimes(1));
      expect(tokens(phone)).toEqual([]);
      vi.setSystemTime(new Date("2026-11-03T10:16:00Z"));
      await store.refresh();
      await vi.waitFor(() => expect(tokens(phone)).toEqual([{ do: "token", server: "https://s", account: "a1", user: "u1", token: "send-only" }]));
    });

    it("is asked for once at a time, so the phone ends with the last one made", async () => {
      const { phone } = await open([], { token: false });
      const answers: ((made: { token: string }) => void)[] = [];
      vi.spyOn(store.api, "captureToken").mockImplementation(() => new Promise((resolve) => answers.push(resolve)));
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(answers).toHaveLength(1));
      phone.nudge();
      await vi.waitFor(() => expect(phone.sent.filter((m) => m.do === "take")).toHaveLength(2));
      await new Promise((r) => setTimeout(r, 20));
      expect(answers).toHaveLength(1);
      answers[0]({ token: "first" });
      await vi.waitFor(() => expect(answers).toHaveLength(2));
      answers[1]({ token: "last" });
      await vi.waitFor(() => expect(tokens(phone).map((m) => m.token)).toEqual(["first", "last"]));
    });

    it.each([
      ["the phone has one", true, false],
      ["the notes are encrypted", false, true]
    ])("is not made when %s", async (_, token, encrypted) => {
      const { phone } = await open([], { token });
      const made = vi.spyOn(store.api, "captureToken").mockResolvedValue({ token: "send-only" });
      if (encrypted) vi.spyOn(keysFor(store), "encrypted").mockReturnValue(true);
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(phone.sent.some((m) => m.do === "take")).toBe(true));
      await new Promise((r) => setTimeout(r, 20));
      expect(made).not.toHaveBeenCalled();
      expect(tokens(phone)).toEqual([]);
    });

    it("is made for encrypted notes once their provider was agreed to, and again after a change back", async () => {
      const claude = { id: "p2", name: "Anthropic", kind: "openai", base_url: null, endpoint: "https://api.example/v1", model: "m", selected: true, key_set: true, key_hint: null };
      const { phone } = await open([], { token: false, providers: [claude] });
      vi.spyOn(store.api, "captureToken").mockResolvedValue({ token: "send-only" });
      const keys = keysFor(store);
      vi.spyOn(keys, "encrypted").mockReturnValue(true);
      vi.spyOn(keys, "ready").mockResolvedValue(undefined as never);
      const told = () => phone.sent.filter((m) => m.do === "target").map((m) => [m.reader, m.reads]).at(-1);
      watchCapture(store);
      await store.refresh();
      await vi.waitFor(() => expect(told()).toEqual(["", null]));
      expect(tokens(phone)).toEqual([]);

      const agreed = ["Anthropic", { host: "api.example", terms: 3 }];
      saveCaptureAiHost(store, { name: "Anthropic", host: "api.example" });
      store.changed();
      await vi.waitFor(() => expect(told()).toEqual(agreed));
      await vi.waitFor(() => expect(tokens(phone)).toHaveLength(1));

      const settings = await store.api.aiSettings();
      store.phone!.reads({ ...settings, providers: [{ ...claude, endpoint: "https://other.example/v1" }] as AiProvider[] });
      await vi.waitFor(() => expect(told()).toEqual(["", null]));
      store.phone!.reads(settings);
      await vi.waitFor(() => expect(told()).toEqual(agreed));
      await vi.waitFor(() => expect(tokens(phone)).toHaveLength(2));

      // Another member of the workspace signs in on this phone.
      store.me = { ...store.me!, user: { ...store.me!.user, id: "u2" } };
      store.changed();
      await vi.waitFor(() => expect(told()).toEqual(["", null]));
    });

    it("is ended with the consent when that is taken back before the AI settings could be read", async () => {
      const { phone } = await open([]);
      const keys = keysFor(store);
      vi.spyOn(keys, "encrypted").mockReturnValue(true);
      vi.spyOn(keys, "ready").mockResolvedValue(undefined as never);
      vi.spyOn(store.api, "aiSettings").mockRejectedValue(new ApiError(0, "Couldn't reach the server"));
      const target = () => phone.sent.filter((m) => m.do === "target").at(-1);
      watchCapture(store);
      await store.refresh();
      saveAgreedHost(store, "entries", "api.example", true);
      store.changed();
      await vi.waitFor(() => expect(phone.sent.some((m) => m.do === "take")).toBe(true));
      await vi.waitFor(() => expect(target()).toMatchObject({ encrypted: true }));
      expect(target()).not.toHaveProperty("reads");

      saveAgreedHost(store, "entries", "api.example", false);
      store.changed();
      await vi.waitFor(() => expect(target()).toMatchObject({ reads: null }));
    });
  });

  it("is written for no workspace while none is open, and for the last one while the app loads", async () => {
    const { phone, storage, start } = await open([]);
    const targets = () => phone.sent.filter((m) => m.do === "target");
    watchCapture(store);
    expect(targets()).toEqual([]);

    storage.removeItem("account");
    start();
    watchCapture(store);
    await vi.waitFor(() => expect(targets()).toEqual([{ do: "target", eink: false, signed_in: true }]));
  });
});
