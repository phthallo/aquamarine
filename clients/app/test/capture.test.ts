import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vitest";
import { Store } from "../src/store";
import { ApiError } from "../src/api";
import { keysFor } from "../src/collection_keys";
import { saveAutonomy, saveCaptureAiHost, suggestionCounts } from "../src/suggest_setting";
import { fileEntry, unfile } from "../src/filing";
import { CaptureChat } from "../src/capture";
import { clearUndo, notice, redoLast, undoLast } from "../src/notify";
import { pageScreen } from "../src/screens/pages";
import { replyInTray, restoreReplies, sendReply, trayReplying } from "../src/unsent_replies";
import type { Nav } from "../src/screens/shell";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { File as NodeFile } from "node:buffer";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// The fake server's today.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(2026, 10, 3, 10, 0));
});
afterEach(() => void vi.useRealTimers());

describe("capture chat in a workspace whose notes are encrypted", () => {
  it("sends nothing to the AI until the person allows the host it names", async () => {
    localStorage.clear();
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const ai = fakeAi(server, [], { reply: "Noted." });
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) =>
      String(input).endsWith("/ai/settings") ? new Response(JSON.stringify({ ai_enabled: true, providers: [provider], servers: [] })) : ai.fetch(input, init);
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    const runs = () => ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");

    await store.captureChat.send("lunch with Sam about the lease");
    expect(runs()).toHaveLength(0);
    expect(store.captureChat.messages[0]).toMatchObject({ plain: true, run: null });
    expect(store.captureChat.consent).toEqual({ name: "Claude", host: "api.anthropic.com" });
    store.captureChat.declineAi();
    await expect(store.captureChat.answer("Home", { id: "r8", conversation_id: "c9" })).rejects.toThrow("Choose Allow in Today");
    expect(runs()).toHaveLength(0);

    store.captureChat.allowAi();
    await store.captureChat.send("then a walk");
    expect(runs()).toHaveLength(1);

    provider.endpoint = "https://api.example.com";
    await expect(store.captureChat.answer("Home", { id: "r8", conversation_id: "c9" })).rejects.toThrow("Choose Allow in Today");
    store.captureChat.allowAi();
    await store.captureChat.answer("Home", { id: "r8", conversation_id: "c9" });
    expect(runs()[1].body).toMatchObject({ conversation_id: "c9", context: { agreed_host: "api.example.com" } });
    vi.spyOn(store.api, "aiRunStatus").mockResolvedValue({ id: "r9", conversation_id: "c9", prompt: "Home", reply: null, status: "failed", error: "Could not reach Claude.", question: null, blocks: [], actions: [] } as never);
    await expect(store.captureChat.answer("Home", { id: "r8", conversation_id: "c9" })).rejects.toThrow("Could not reach Claude.");
    store.stop();
  });

  it("asks again for a host agreed to before workflow names were sent", async () => {
    localStorage.clear();
    const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const ai = fakeAi(server, [], { aiProviders: [provider] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    localStorage.setItem("aquamarine.capture-ai.u1.a1", JSON.stringify({ terms: 3, hosts: ["api.anthropic.com"] }));

    await store.captureChat.send("lunch with Sam");
    expect(store.captureChat.consent).toEqual({ name: "Claude", host: "api.anthropic.com" });
    store.stop();
  });
});

const FOLDER = { id: "f1", kind: "folder", title: "Novel", body: "", updated_at: "2026-11-01T10:00:00Z" };
const IDEAS = { id: "n1", kind: "page", title: "Ideas", body: "# Ideas\n\nA lighthouse keeper\n", parent_id: "f1", updated_at: "2026-11-01T10:00:00Z" };
const filing = (kind: string, destination_id: string | null, confidence = 0.9) => ({ type: "filing", anchor: null, kind, destination_id, title: "Dragon heist", confidence, reason: "a story idea" });
const stampOf = (sent: Date) => `${String(sent.getHours()).padStart(2, "0")}:${String(sent.getMinutes()).padStart(2, "0")}`;

async function chat(blocks: unknown[], actions: unknown[] = [], more: { pages?: unknown[]; projects?: unknown[]; events?: unknown[] } = {}) {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }, ...(more.pages ?? [])], projects: more.projects ?? [], events: more.events ?? [] });
  const ai = fakeAi(server, actions, { blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  server.me.user.ai_enabled = true;
  await store.refresh();
  const body = () => server.state.pages.find((p: any) => p.id === "p1").body as string;
  return { store, body, ai, server };
}

it("leaves an event to the person when the AI's change waits for them", async () => {
  const event = { id: "a1", tool: "events_create", summary: "Create event “Dentist”", arguments: { title: "Dentist", starts_at: "2026-11-04T10:00:00Z", ends_at: "2026-11-04T11:00:00Z" }, wait_reason: "This change waits for you because the AI opened a picture first." };
  const { store, ai } = await chat([], [event]);
  await store.captureChat.send("what does this say?");
  expect(ai.requests.filter((r: { path: string }) => r.path.startsWith("/ai/actions/") && r.path.endsWith("/apply"))).toEqual([]);
  store.stop();
});

it("sends a picture of encrypted notes only for a message from this device", async () => {
  const { store } = await chat([]);
  const keys = keysFor(store);
  keys.ready = async () => {};
  keys.encrypted = () => true;
  vi.spyOn(store.api, "aiSettings").mockResolvedValue({ providers: [{ id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true }] } as any);
  saveCaptureAiHost(store, { name: "Claude", host: "api.anthropic.com" });
  vi.spyOn(store.attachments, "loaded", "get").mockReturnValue(true);
  vi.spyOn(store.attachments, "find").mockImplementation((name) => (name === "list.jpg" ? { id: "mine", name, content_type: "image/jpeg" } as any : null));
  vi.spyOn(store.attachments, "load").mockResolvedValue(undefined as any);
  const sent = vi.spyOn(store.api, "sendPicture").mockResolvedValue(null);
  const { pictureIds, sendPictures } = await import("../src/pictures");
  await pictureIds(store, "![[list.jpg]]");
  vi.useFakeTimers({ toFake: ["setTimeout"] });
  try {
    void sendPictures(store, { id: "r1", pictures_wanted: ["other", "mine"] } as any);
    await vi.waitFor(() => expect(sent).toHaveBeenCalled());
    expect(sent.mock.calls.map(([, picture]) => (picture as any).id)).toEqual(["mine"]);
  } finally {
    vi.useRealTimers();
    localStorage.clear();
  }
  store.stop();
});

const task = (id: string, title: string) => ({ id, tool: "tasks_create", summary: `Create task “${title}”`, arguments: { title } });

describe("capture chat messages in the daily note", () => {
  it.each([
    ["a one-line message that made one task", "call mum tomorrow", [task("a1", "Call mum")]]
  ])("keeps %s there", async (_, text, actions) => {
    const { store, body } = await chat([], actions);
    await store.captureChat.send(text);
    await store.flush();
    expect(body()).toContain(text.split("\n").at(-1));
    store.stop();
  });

  it("saves an event that this device has to encrypt, and leaves one that waits for the person", async () => {
    const event = (id: string, more: object = {}) => ({ id, tool: "events_create", summary: "Create event “Swim”", arguments: { title: "Swim", starts_at: "2026-11-04T10:00:00Z", ends_at: "2026-11-04T11:00:00Z" }, ...more });
    const { store } = await chat([], [event("a1"), event("a2", { wait_reason: "This change waits for you because the AI read a web page first." })]);
    const decide = vi.spyOn(store.ai, "decide");
    await store.captureChat.send("swimming, see https://pool.example/times");
    expect(decide.mock.calls.map(([action]) => action.id)).toEqual(["a1"]);
    store.stop();
  });

  it("goes last in the day before's note when sent after midnight, before the app has the new day", async () => {
    vi.setSystemTime(new Date(2026, 10, 3, 22, 0));
    const { store, body } = await chat([]);
    await store.captureChat.send("dinner");
    vi.setSystemTime(new Date(2026, 10, 4, 0, 2));
    await store.captureChat.send("off to bed");
    await store.flush();
    expect(body()).toContain("**22:00** dinner\n\n**00:02 · 2026-11-04** off to bed");
    store.stop();
  });
});

describe("capture chat during a meeting", () => {
  it("writes an entry sent during a meeting into the meeting's note, and one sent after into today's note", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-11-03T10:15:00Z"));
    const meeting = { id: "m1", kind: "page", title: "Design review", body: "", updated_at: "2026-11-01T10:00:00Z" };
    const event = { id: "e1", title: "Design review", starts_at: "2026-11-03T10:00:00Z", ends_at: "2026-11-03T10:30:00Z", all_day: false, record_refs: ["aquamarine/note-m1"] };
    const { store, body, server } = await chat([], [], { pages: [meeting], events: [event] });
    const meetingBody = () => server.state.pages.find((p: any) => p.id === "m1").body as string;
    try {
      await store.captureChat.send("went with the blue logo");
      await store.flush();
      expect(meetingBody()).toContain("went with the blue logo");
      expect(body()).not.toContain("went with the blue logo");

      vi.setSystemTime(new Date("2026-11-03T10:45:00Z"));
      await store.captureChat.send("lunch with Sam");
      await store.flush();
      expect(body()).toContain("lunch with Sam");
      expect(meetingBody()).not.toContain("lunch with Sam");
    } finally {
      vi.useRealTimers();
      store.stop();
    }
  });
});

describe("capture chat conversations", () => {
  it("adds the unsent words of a question to those typed before they were read back, and leaves another tab's alone", async () => {
    const server = fakeServer({ today: "2026-11-03", aiEnabled: true });
    const disk = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const tab = async () => {
      const store = new Store(disk, { fetch: server.fetch });
      onTestFinished(() => store.stop());
      await store.refresh();
      replyInTray(store, { id: "r8", conversation_id: "c9" }, "Which tea?");
      return { store, words: trayReplying(store)!.words };
    };
    const first = await tab();
    first.words[1]("Oolong");
    await first.store.captureChat.keeping;

    // It opens the same reply and types nothing.
    const second = await tab();
    await second.store.captureChat.keeping;
    expect(second.words[0]()).toBe("Oolong");
    const third = await tab();
    third.words[1]("with milk");
    await third.store.captureChat.keeping;
    expect(third.words[0]()).toBe("Oolong\nwith milk");
  });

  it("keeps an unsent reply sealed while notes are encrypted, makes no task of it, and reads it back", async () => {
    const { store, server, ai } = await chat([]);
    await encryptPages(server, store, "Lunch with Anna");
    vi.spyOn(store.api, "aiSettings").mockResolvedValue({ ai_enabled: true, servers: [], providers: [{ id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true }] } as never);
    const kept = vi.spyOn(store, "writeKept");
    replyInTray(store, { id: "r8", conversation_id: "c9" }, "Which tea?");
    await sendReply(store, trayReplying(store)!, "- [ ] buy oolong");
    expect(trayReplying(store)!.error[0]()).toContain("Choose Allow in Today");
    expect(ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs")).toEqual([]);
    expect([...store.tasks.values()].map((t) => t.title)).not.toContain("buy oolong");
    await store.captureChat.keeping;
    const texts = kept.mock.calls.filter(([key]) => key.endsWith("|capture_replies")).map(([, text]) => text);
    expect(texts.at(-1)).toContain("sealed");
    // Not "tea" alone, which the random letters of the sealed text can contain.
    expect(texts.join()).not.toMatch(/oolong|Which tea/);

    store.captureChat.allowAi();
    store.captureChat.clear();
    await restoreReplies(store, () => true);
    expect(trayReplying(store)).toMatchObject({ to: { id: "r8", conversation_id: "c9", text: "Which tea?" } });
    expect(trayReplying(store)!.words[0]()).toBe("- [ ] buy oolong");
    await sendReply(store, trayReplying(store)!, "- [ ] buy oolong");
    expect(ai.requests.find((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs").body.context).toMatchObject({ answers: "r8" });
    store.stop();
  });

  // One tab sends a reply whose answer is held back; the other opens then.
  async function tabs() {
    const held = new Map<string, () => void>();
    const waiting: (() => void)[] = [];
    const locks = {
      async request(name: string, ...[options, work]: [{ ifAvailable?: boolean }, (lock: unknown) => Promise<unknown>] | [() => Promise<unknown>, undefined?]) {
        const run = work ?? options as () => Promise<unknown>;
        if ("ifAvailable" in options && options.ifAvailable && held.has(name)) return run(null);
        while (held.has(name)) await new Promise<void>((r) => waiting.push(r));
        const gone = new Promise<void>((r) => { held.set(name, r); });
        try {
          return await Promise.race([run({ name }), gone]);
        } finally {
          held.delete(name);
          waiting.splice(0).forEach((w) => w());
        }
      },
      async query() { return { held: [...held.keys()].map((name) => ({ name })) }; }
    };
    const server = fakeServer({ today: "2026-11-03", aiEnabled: true });
    const runs: { id: string; [key: string]: unknown }[] = [];
    let answer!: (response: Response) => void;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(url)).pathname;
      if (path.endsWith("/ai/runs") && init.method === "POST") {
        const { context, ...body } = JSON.parse(String(init.body));
        const sent = new Promise<Response>((resolve) => { answer = resolve; });
        return sent.then((response) => {
          if (!response.ok) return response;
          runs.push({ id: "r9", ...body, sent_id: context.sent_id, answers: context.answers, status: "done", reply: "Nice.", error: null, question: null, actions: [], created_at: "2026-11-03T10:00:00Z" });
          return Response.json(runs[0], { status: 202 });
        });
      }
      if (path.endsWith("/conversation")) return Response.json([{ id: "c9", conversation_id: "c9", status: "done", prompt: "tea", reply: null, question: null, actions: [], created_at: "2026-11-03T09:00:00Z" }, ...runs]);
      if (path.endsWith("/ai/runs/r9")) return Response.json(runs[0]);
      return server.fetch(url, init);
    };
    const disk = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const tab = async () => {
      const store = new Store(disk, { fetch });
      onTestFinished(() => store.stop());
      await store.refresh();
      await restoreReplies(store, () => true);
      return store;
    };
    const first = await tab();
    Object.defineProperty(navigator, "locks", { value: locks, configurable: true });
    onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
    replyInTray(first, { id: "c9", conversation_id: "c9" }, "Which tea?");
    const sending = sendReply(first, trayReplying(first)!, "Oolong");
    await vi.waitFor(() => expect(answer).toBeDefined());
    await first.captureChat.keeping;
    const second = await tab();
    await new Promise((r) => setTimeout(r, 50));
    const said = () => second.captureChat.replies.map((d) => [d.words[0](), d.error[0]()]).filter(([words, error]) => words || error);
    expect(said()).toEqual([]);
    // As the browser does with the locks of a tab that closes.
    const close = () => { for (const [name, release] of held) if (name.includes("|capture_replies|")) release(); };
    return { first, second, sending, said, close, answer: (response: Response) => answer(response) };
  }

  it("doesn't call a reply unsent that another tab is still sending", async () => {
    const { first, second, sending, said, answer } = await tabs();
    answer(new Response());
    await sending;
    await first.captureChat.keeping;
    await new Promise((r) => setTimeout(r, 50));
    expect(said()).toEqual([]);
    await second.captureChat.keeping;
    expect(await second.readKept(second.keptKey("capture_replies")!)).toBeNull();
  });

  it("leaves a reply that another tab couldn't send to that tab", async () => {
    const { first, sending, said, answer } = await tabs();
    answer(Response.json({ error: "AI features are off." }, { status: 403 }));
    await sending;
    await first.captureChat.keeping;
    await new Promise((r) => setTimeout(r, 50));
    expect(said()).toEqual([]);
    expect(trayReplying(first)!.words[0]()).toBe("Oolong");
  });

  it("gives back a reply that another tab was sending as it closed", async () => {
    const { said, close } = await tabs();
    close();
    await vi.waitFor(() => expect(said()).toEqual([["Oolong", "Not sent: the app closed before it went out."]]));
  });

  // A server from before conversations went on however long they are.
  it("starts a new conversation when the server says that the day's one is full", async () => {
    const { store, ai } = await chat([]);
    const aiRun = store.api.aiRun.bind(store.api);
    const sizes = new Map<string, number>();
    store.api.aiRun = async (prompt, context, conversation, again) => {
      if (conversation && sizes.get(conversation)! >= 30) throw new ApiError(409, "This conversation is long enough; start a new one.");
      const run = await aiRun(prompt, context, conversation, again);
      sizes.set(run.conversation_id, (sizes.get(run.conversation_id) ?? 0) + 1);
      return run;
    };
    vi.spyOn(store.api, "aiConversation").mockResolvedValue([{ id: "r30", status: "done" }] as never);
    for (let n = 1; n <= 33; n++) await store.captureChat.send(`note ${n}`);
    expect(store.captureChat.messages.map((m) => m.error).filter(Boolean)).toEqual([]);
    const runs = ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");
    expect(runs.map((r: { body: { conversation_id?: string } }) => r.body.conversation_id)).toEqual([undefined, ...Array(29).fill("r1"), undefined, "r31", "r31"]);
    store.stop();
  }, 20_000);

  // The answer ended between the refusal and the look at the conversation.
  it("stays in the day's conversation when the answer in it has just ended", async () => {
    const { store, ai } = await chat([]);
    await store.captureChat.send("tea");
    const { aiRun } = store.api;
    vi.spyOn(store.api, "aiRun").mockRejectedValueOnce(new ApiError(409, "The last answer is still being written.")).mockImplementation(aiRun.bind(store.api));
    vi.spyOn(store.api, "aiConversation").mockResolvedValue([{ id: "r1", status: "done" }] as never);
    await store.captureChat.send("a walk");
    expect(ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs").at(-1).body).toMatchObject({ prompt: "a walk", conversation_id: "r1" });
    store.stop();
  });

  it("keeps one conversation through a day of many messages", async () => {
    const { store, ai } = await chat([]);
    for (let n = 1; n <= 31; n++) await store.captureChat.send(`note ${n}`);
    const runs = ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");
    expect(runs.map((r: { body: { conversation_id?: string } }) => r.body.conversation_id)).toEqual([undefined, ...Array(30).fill("r1")]);
    store.stop();
  }, 20_000);
});

describe("capture chat entries whose words the AI links", () => {
  const AQ = { id: "aq", kind: "page", title: "Aquamarine (Arrayah residency)", body: "", updated_at: "2026-11-01T10:00:00Z" };
  const twin = { ...IDEAS, id: "n2" };
  const standup = { id: "e1", title: "Daily standup", starts_at: "2026-11-02T10:00:00Z", ends_at: "2026-11-02T10:30:00Z", all_day: false };
  const link = (words: string, record: string) => ({ words, record });

  it("turns the words into links and adds nothing else, and Undo restores them as typed", async () => {
    const { store, body } = await chat([{ type: "journal", links: [
      link("aquamarine", "aquamarine/note-aq"), link("standup", "aquamarine/event-e1"),
      // Its title opens another note, this is the entry's own note, and this one is gone.
      link("ideas", "aquamarine/note-n2"), link("more", "aquamarine/note-p1"), link("bit", "aquamarine/note-gone")
    ] }], [], { pages: [AQ, FOLDER, IDEAS, twin], events: [standup] });
    await store.captureChat.send("worked on aquamarine ideas a bit more after standup");
    await store.flush();
    const [message] = store.captureChat.messages;
    const stamp = `**${stampOf(message.sent)}** `;
    const linked = `${stamp}worked on [[Aquamarine (Arrayah residency)|aquamarine]] ideas a bit more after [standup](aquamarine:aquamarine/event-e1)`;
    expect(body()).toBe(`## Journal\n\n${linked}\n`);
    expect(message).toMatchObject({ written: linked, linked: { names: ["Aquamarine (Arrayah residency)", "Daily standup"] } });

    await store.captureChat.unlink(message.id);
    await store.flush();
    expect(body()).toBe(`## Journal\n\n${stamp}worked on aquamarine ideas a bit more after standup\n`);
    await store.captureChat.unjournal(message.id);
    await store.flush();
    expect(body()).toBe("## Journal\n");
    store.stop();
  });

  it.each([
    ["a request", "find my aquamarine notes", [{ type: "not_journal" }]]
  ])("still takes %s out of the note when the AI linked it or sent text for it", async (_, text, blocks) => {
    const { store, body } = await chat([...blocks, { type: "journal", text: "The aquamarine notes are in Projects.", links: [link("aquamarine", "aquamarine/note-aq")] }], [], { pages: [AQ] });
    await store.captureChat.send(text);
    await store.flush();
    expect(body()).not.toContain("aquamarine");
    store.stop();
  });

  it("links nothing with Links set to Off", async () => {
    localStorage.clear();
    const { store, body } = await chat([{ type: "journal", links: [link("aquamarine", "aquamarine/note-aq")] }], [], { pages: [AQ] });
    saveAutonomy(store, "link", "off");
    await store.captureChat.send("worked on aquamarine");
    await store.flush();
    expect(body()).toMatch(/\*\* worked on aquamarine\n$/);
    store.stop();
    localStorage.clear();
  });

  it("changes nothing in an entry edited since", async () => {
    const { store, body, ai } = await chat([{ type: "journal", links: [link("aquamarine", "aquamarine/note-aq")] }], [], { pages: [AQ] });
    // The person edits the entry while the AI reads it.
    const fetch = ai.fetch;
    const edited = () => store.pages.get("p1")!.body!.replace("a bit more", "all day");
    let done = false;
    store.api.fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      if (!done && init.method === "POST" && String(input).endsWith("/ai/runs")) {
        done = true;
        await store.updatePage("p1", { body: edited() });
      }
      return fetch(input, init);
    };
    await store.captureChat.send("worked on aquamarine a bit more");
    await store.flush();
    expect(done).toBe(true);
    expect(body()).toMatch(/\*\* worked on aquamarine all day\n$/);
    expect(store.captureChat.messages[0].linked).toBeFalsy();
    store.stop();
  });
});

describe("capture chat messages the AI reads as requests", () => {
  it("leaves a request out of today's note, and Keep puts it back at the time it was sent", async () => {
    const { store, body } = await chat([{ type: "not_journal" }]);
    await store.captureChat.send("help me get started with projects");
    await store.flush();
    const [message] = store.captureChat.messages;
    expect(message).toMatchObject({ written: null, leftOut: true });
    expect(body()).not.toContain("help me get started");

    await store.captureChat.keep(message.id);
    await store.flush();
    const stamp = `${String(message.sent.getHours()).padStart(2, "0")}:${String(message.sent.getMinutes()).padStart(2, "0")}`;
    expect(body()).toContain(`**${stamp}** help me get started with projects`);
    expect(store.captureChat.messages[0]).toMatchObject({ leftOut: false, written: expect.any(String) });
    store.stop();
  });

  it("puts two back at once while today's note loads again", async () => {
    const { store, body, server } = await chat([{ type: "not_journal" }]);
    await store.captureChat.send("help me plan the trip");
    await store.captureChat.send("what's left to pack");
    await store.flush();
    // Changed on another device, so its text isn't on this one.
    server.state.pages.find((p: any) => p.id === "p1").updated_at = "2026-11-03T12:00:00Z";
    await store.refresh();
    expect(store.pages.get("p1")?.body).toBeUndefined();

    await Promise.all(store.captureChat.messages.map((m) => store.captureChat.keep(m.id)));
    await store.flush();
    expect(body()).toContain("help me plan the trip");
    expect(body()).toContain("what's left to pack");
    store.stop();
  });
});

describe("capture chat messages that ask for a workflow", () => {
  const REVIEW = { id: "w1", name: "Weekly review", runs_on: "server" };
  const asks = { type: "workflow", id: "w1", name: "Weekly review" };
  const said = (body: unknown, status: number) => new Response(JSON.stringify(body), { status });

  // `answers`: what each start is answered in turn; the last one repeats.
  // `clock`: the time the capture run is read at.
  async function asking(blocks: unknown[], answers: ((id: string) => Response)[], clock?: Date) {
    const server = fakeServer({ today: "2026-11-03", workflows: [REVIEW], pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const ai = fakeAi(server, [], { blocks });
    const starts: { path: string; id: string }[] = [];
    const written: string[] = [];
    const list = { busy: false };
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      if (path === "/workflows" && list.busy) return said({ error: "Too many requests." }, 429);
      if (/^\/workflows\/\w+\/run$/.test(path)) {
        const { id } = JSON.parse(String(init.body));
        starts.push({ path, id });
        return answers[Math.min(starts.length, answers.length) - 1](id);
      }
      if (path === "/ai/runs" && init.method === "POST") {
        written.push(JSON.parse(String(init.body)).context.written_at);
        if (clock) vi.setSystemTime(clock);
      }
      return ai.fetch(input, init);
    };
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    server.me.user.ai_enabled = true;
    // As opening the app, also again on the same device.
    const open = async () => {
      const store = new Store(storage, { fetch });
      await store.refresh();
      onTestFinished(() => store.stop());
      return { store, message: () => store.captureChat.messages[0] };
    };
    return { ...(await open()), open, starts, written, list };
  }
  const made = (id: string) => said({ run_id: id }, 201);
  const lost = () => { throw new TypeError("Failed to fetch"); };
  const repeated = (id: string) => said({ run_id: id, workflow_id: "w1", repeated: true }, 200);

  it("starts it once, with the message's own id, also when the first answer is lost", async () => {
    const { store, starts, message, list } = await asking([{ type: "not_journal" }, asks], [lost, repeated]);
    await store.captureChat.send("run my weekly review");
    expect(message().workflow).toMatchObject({ state: "ask", error: expect.any(String) });

    list.busy = true;
    await store.captureChat.runWorkflow(message().id);
    expect(message().workflow).toMatchObject({ state: "ask", error: "Too many requests." });
    list.busy = false;
    await store.captureChat.runWorkflow(message().id);
    expect(message().workflow).toMatchObject({ name: "Weekly review", state: "started" });
    await store.captureChat.runWorkflow(message().id);
    const sent = { path: "/workflows/w1/run", id: message().id.replace("c-", "") };
    expect(starts).toEqual([sent, sent]);
  });

  it("offers Run after a restart, under the same run id, until it has started", async () => {
    const { store, starts, open } = await asking([{ type: "not_journal" }, asks], [lost, repeated]);
    await store.captureChat.send("run my weekly review");
    store.stop();

    const again = await open();
    await vi.waitFor(() => expect(again.message()?.workflow).toMatchObject({ name: "Weekly review", state: "ask" }));
    expect(starts).toHaveLength(1);
    await again.store.captureChat.runWorkflow(again.message().id);
    expect(again.message().workflow!.state).toBe("started");
    expect(starts[1]).toEqual(starts[0]);
    const kept = () => again.store.readKept(again.store.keptKey("capture_to_start")!);
    // While it runs, its line comes back after another reload.
    await vi.waitFor(async () => expect(JSON.parse((await kept())!)).toMatchObject([{ runId: starts[0].id, started: "w1" }]));
  });

  it("says why an answer given outside Today started nothing, with Run", async () => {
    const { store, message } = await asking([asks], [() => said({ error: "This workflow is already running." }, 422), made]);
    await store.captureChat.answer("Weekly review", { id: "r8", conversation_id: "c9" });
    const note = () => document.getElementById("note")!;
    expect(note().textContent).toContain("Not started: Weekly review. This workflow is already running.");

    [...note().querySelectorAll("button")].find((b) => b.textContent === "Run")!.click();
    await vi.waitFor(() => expect(message().workflow!.state).toBe("started"));
  });

  it("shows why a start failed, and Run asks for a new run", async () => {
    const { store, starts, message } = await asking([asks], [(id) => said({ error: "The model is gone.", run_id: id }, 422), made]);
    await store.captureChat.send("shipped it, now run my weekly review");
    expect(message()).toMatchObject({ leftOut: false, workflow: { state: "ask", error: "The model is gone." } });

    await store.captureChat.runWorkflow(message().id);
    expect(message().workflow).toEqual({ id: "w1", name: "Weekly review", runId: starts[1].id, state: "started" });
    expect(starts[1].id).not.toBe(starts[0].id);
  });

  it.each([
    ["the run read text from outside", { ...asks, confirm: true }, undefined],
    ["the message was written on an earlier day", asks, new Date(2026, 10, 4, 0, 1)]
  ])("waits for Run when %s", async (_, block, clock) => {
    vi.setSystemTime(new Date(2026, 10, 3, 23, 59));
    const { store, starts, written, message } = await asking([block], [made], clock);
    await store.captureChat.send("run my weekly review");
    expect(written).toEqual([new Date(2026, 10, 3, 23, 59).toISOString()]);
    expect(message().workflow).toMatchObject({ state: "ask" });
    expect(message().workflow).not.toHaveProperty("error");
    expect(starts).toEqual([]);

    await store.captureChat.runWorkflow(message().id);
    expect(starts).toHaveLength(1);
    expect(message().workflow!.state).toBe("started");
  });
});

describe("capture chat checkbox lines with the AI on", () => {
  const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
  // Every POST in the order it was sent; the run can fail or never answer.
  // `applies`: the server applies the first action, to the first task, during the run.
  async function quickChat(actions: unknown[] = [], run: "answers" | "fails" | "hangs" | "applies" | "waits" = "answers", note = "p1") {
    const storage = memoryStorage({ server: "https://s", token: "tok", account: "a1" });
    const server = fakeServer({ today: "2026-11-03", tasks: [], pages: [{ id: note, title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
    const ai = fakeAi(server, actions);
    const order: string[] = [];
    let release!: () => void;
    const released = new Promise<void>((done) => { release = done; });
    const finish = Object.assign(vi.fn(() => released), { release });
    const fetch = async (input: RequestInfo | URL, init: RequestInit = {}) => {
      const path = new URL(String(input)).pathname.replace(/^\/api\/v1/, "");
      if (init.method === "POST") order.push(path);
      if (path === "/ai/settings") return new Response(JSON.stringify({ ai_enabled: true, providers: [provider], servers: [] }));
      // The server lists only the tasks that aren't subtasks.
      if (path === "/tasks" && (init.method ?? "GET") === "GET") return Response.json(server.state.tasks.filter((t: { parent_id?: string }) => !t.parent_id));
      if (path === "/ai/runs" && init.method === "POST" && run === "waits") await finish();
      if (path === "/ai/runs" && init.method === "POST" && run === "fails") return new Response(JSON.stringify({ error: "The provider is down." }), { status: 502 });
      if (path === "/ai/runs" && init.method === "POST" && run === "hangs") return new Promise<Response>(() => {});
      if (path === "/ai/runs" && init.method === "POST" && run === "applies") {
        const action = actions[0] as { id: string; arguments: { id?: string } };
        action.arguments.id = server.state.tasks[0].id;
        const answer = await ai.fetch(input, init);
        await ai.fetch(`https://s/api/v1/ai/actions/${action.id}/apply`, { method: "POST" });
        return answer;
      }
      return ai.fetch(input, init);
    };
    const store = new Store(storage, { fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    const captures = () => server.state.requests.filter((r: { path: string }) => r.path === "/captures").map((r: { body: { text: string } }) => r.body.text);
    const runBodies = () => ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs").map((r: { body: any }) => r.body);
    return { store, server, order, storage, captures, runBodies, finish };
  }

  it.each([
    ["- [ ] call mum tomorrow 3pm #family", ["call mum tomorrow 3pm #family"]],
    ["rough day\n- [ ] book physio\n- [ ] pay rent", ["book physio", "pay rent"]]
  ])("saves the checkbox lines of %j as tasks before the AI run and names them to it", async (text, lines) => {
    const { store, server, order, captures, runBodies } = await quickChat();
    await store.captureChat.send(text);
    expect(captures()).toEqual(lines);
    expect(order.indexOf("/ai/runs")).toBeGreaterThan(order.lastIndexOf("/captures"));
    expect(runBodies()[0].context.quick_task_ids).toEqual(server.state.tasks.map((t: { id: string }) => t.id));
    expect(store.captureChat.messages[0].tasks).toBe(lines.length);
    store.stop();
  });

  it("saves nothing before the AI answers for a line that isn't a checkbox", async () => {
    const { store, captures, runBodies } = await quickChat();
    await store.captureChat.send("call mum tomorrow 3pm");
    expect(captures()).toEqual([]);
    expect(runBodies()[0].context).not.toHaveProperty("quick_task_ids");
    store.stop();
  });

  it("keeps one task when the AI reads the line differently, and Undo puts back the parser's reading", async () => {
    const correction = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { id: "t1", title: "Call mum", due_on: "2026-11-04" } };
    const { store, server } = await quickChat([correction]);
    await store.captureChat.send("- [ ] cal mum tmrw arvo");
    const action = store.captureChat.messages[0].run!.actions[0];
    expect(await store.ai.decide(action, "apply")).toBe(true);
    expect(server.state.tasks).toHaveLength(1);
    expect(server.state.tasks[0]).toMatchObject({ id: "t1", title: "Call mum", due_on: "2026-11-04" });
    expect(await store.ai.decide(store.ai.latest(action), "undo")).toBe(true);
    expect(server.state.tasks).toHaveLength(1);
    expect(server.state.tasks[0].title).toBe("cal mum tmrw arvo");
    store.stop();
  });

  it("counts what the AI changed as part of the task on Undo, and keeps a task edited after that", async () => {
    const correction = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { title: "Call mum" } };
    const { store, server } = await quickChat([correction], "applies");
    clearUndo();
    await store.captureChat.send("- [ ] cal mum\n- [ ] pay rent");
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Call mum", "pay rent"]);
    const rent = server.state.tasks.find((t: { title: string }) => t.title === "pay rent")!;
    await store.updateTask(rent.id, { notes: "Ask for a receipt" });
    await store.flush();
    await undoLast();
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["pay rent"]);
    expect(store.captureChat.messages[0].tasks).toBe(1);
    store.stop();
  });

  it("keeps on Undo a task edited while the AI still read the entry", async () => {
    const correction = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { title: "Call mum" } };
    const { store, server } = await quickChat([correction], "applies");
    clearUndo();
    const run = store.api.aiRun.bind(store.api);
    vi.spyOn(store.api, "aiRun").mockImplementationOnce(async (...sent) => {
      await store.updateTask(server.state.tasks.find((t: { title: string }) => t.title === "pay rent")!.id, { due_on: "2026-11-09" });
      await store.flush();
      return run(...sent);
    });
    await store.captureChat.send("- [ ] cal mum\n- [ ] pay rent");
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["Call mum", "pay rent"]);
    await undoLast();
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["pay rent"]);
    store.stop();
  });

  it("deletes a task that the AI put under another line's task on Undo, and Redo makes both again", async () => {
    const nesting = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { parent_id: "" } };
    const { store, server } = await quickChat([nesting], "applies");
    clearUndo();
    const run = store.api.aiRun.bind(store.api);
    vi.spyOn(store.api, "aiRun").mockImplementationOnce((...sent) => {
      // `quickChat` has the first task changed.
      const [party, friends] = server.state.tasks;
      nesting.arguments.parent_id = party.id;
      server.state.tasks = [friends, party];
      return run(...sent);
    });
    await store.captureChat.send("- [ ] plan party\n  - [ ] invite friends");
    await store.flush();
    await undoLast();
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    await redoLast();
    await store.flush();
    const [party, friends] = server.state.tasks;
    expect([party, friends]).toMatchObject([{ title: "plan party" }, { title: "invite friends", parent_id: party.id }]);
    store.stop();
  });

  const BOX = "long day\n- [ ] pack the craft box saturday\n  - [ ] glue sticks\n  - [ ] glue sticks #craft";
  const nested = (server: { state: { tasks: { id: string; title: string; parent_id?: string }[] } }) =>
    server.state.tasks.map((t) => [t.title, server.state.tasks.find((p) => p.id === t.parent_id)?.title ?? null]);

  it("puts an entry's indented lines under their task, names each to the AI, and Undo and Redo take all of them", async () => {
    const { store, server, runBodies } = await quickChat();
    clearUndo();
    await store.captureChat.send(BOX);
    await store.flush();
    const all = [["pack the craft box saturday", null], ["glue sticks", "pack the craft box saturday"], ["glue sticks", "pack the craft box saturday"]];
    expect(nested(server)).toEqual(all);
    expect(server.state.tasks[2]).toMatchObject({ tags: ["craft"], page_id: "p1", source_anchor: "10:00" });
    expect(runBodies()[0].context.quick_task_ids).toEqual(server.state.tasks.map((t: { id: string }) => t.id));
    expect(document.querySelector("#note")?.textContent).toContain("Added 3 tasks");
    await undoLast();
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    expect(store.captureChat.messages[0].tasks).toBe(0);
    await redoLast();
    await store.flush();
    expect(nested(server)).toEqual(all);
    expect(store.captureChat.messages[0].tasks).toBe(3);
    store.stop();
  });

  it("keeps the task and its subtasks on Undo when a subtask was renamed since", async () => {
    const { store, server } = await quickChat();
    clearUndo();
    await store.captureChat.send(`${BOX}\n- [ ] buy milk`);
    await store.flush();
    await store.updateTask(server.state.tasks[1].id, { title: "glue gun" });
    await store.flush();
    await undoLast();
    await store.flush();
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["pack the craft box saturday", "glue gun", "glue sticks"]);
    expect(store.captureChat.messages[0].tasks).toBe(3);
    store.stop();
  });

  it.each([["online", false], ["made offline", true]])("keeps a task whole on Undo %s when another device gave it a subtask, and Redo makes only the others", async (_, offline) => {
    const { store, server } = await quickChat();
    clearUndo();
    store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
    await store.captureChat.send(`${BOX}\n- [ ] buy milk`);
    await store.flush();
    const boxed = nested(server).filter(([title]) => title !== "buy milk");
    const mine = ["Mine", "pack the craft box saturday"];
    const elsewhere = () => server.state.tasks.push({ id: "s1", title: "Mine", status: "done", parent_id: server.state.tasks[0].id });
    const note = () => document.querySelector("#note")?.textContent;
    if (offline) server.state.down = true;
    else elsewhere();
    await undoLast();
    if (offline) {
      expect(store.captureChat.messages[0].tasks).toBe(0);
      elsewhere();
      // The try made offline may still be ending.
      await store.flush();
      server.state.down = false;
      await store.flush();
      expect(note()).toContain("This was edited after the change, so undo would lose that edit.");
    } else expect(note()).toContain("Undone, except 3 tasks edited since.");
    expect(nested(server)).toEqual([...boxed, mine]);
    expect(store.captureChat.messages[0].tasks).toBe(3);
    await vi.waitFor(() => expect(server.state.decisions.filter((d: { decision: string }) => d.decision === "dismissed")).toHaveLength(1));
    await redoLast();
    await store.flush();
    expect(nested(server)).toEqual([...boxed, mine, ["buy milk", null]]);
    expect(store.captureChat.messages[0].tasks).toBe(4);
    store.stop();
  });

  it("takes a one-line message out of the note when the AI put its task under another one", async () => {
    const nesting = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { parent_id: "old" } };
    const { store, server } = await quickChat([nesting], "applies");
    const run = store.api.aiRun.bind(store.api);
    vi.spyOn(store.api, "aiRun").mockImplementationOnce((...sent) => {
      server.state.tasks.push({ id: "old", title: "plan party", status: "inbox", tags: [] });
      return run(...sent);
    });
    await store.captureChat.send("- [ ] invite friends");
    await store.flush();
    expect(server.state.tasks[0]).toMatchObject({ title: "invite friends", parent_id: "old" });
    expect(server.state.pages.find((p: { id: string }) => p.id === "p1")!.body).not.toContain("invite friends");
    store.stop();
  });

  it("drops the number of a top line and of an indented one", async () => {
    const { store, server } = await quickChat();
    await store.captureChat.send("- [ ] 1. pack the craft box\n  - [ ] 2. glue sticks");
    await store.flush();
    expect(nested(server)).toEqual([["pack the craft box", null], ["glue sticks", "pack the craft box"]]);
    store.stop();
  });

  // The import of the code that reads indented lines waits for `chunk`.
  const loadingChunk = (store: Store, chunk: () => Promise<void>) => {
    // Its own import runs at the same time, and vitest mocks only one of two.
    vi.spyOn(store.captureChat as unknown as { takeBackUndone: () => void }, "takeBackUndone").mockImplementation(() => {});
    vi.doMock("../src/quick_tasks", async (actual) => {
      await chunk();
      return actual();
    });
    onTestFinished(() => { vi.doUnmock("../src/quick_tasks"); });
  };
  const lostChunk = () => Promise.reject(new TypeError("Failed to fetch dynamically imported module"));

  it.each([
    ["indented lines, with the AI on", BOX, true, ["pack the craft box saturday", "glue sticks", "glue sticks #craft"]]
  ])("makes a top task of each line when the code for indented ones can't load: %s", async (_, text, ai, lines) => {
    const { store, server, captures } = await quickChat();
    server.me.user.ai_enabled = ai;
    await store.refresh();
    loadingChunk(store, lostChunk);
    await store.captureChat.send(text);
    await store.flush();
    expect(captures()).toEqual(lines);
    expect(nested(server)).toEqual(lines.map((line) => [line, null]));
    expect(store.captureChat.messages[0].tasks).toBe(lines.length);
    store.stop();
  });

  it.each([
    ["the AI on", true, true],
    ["the AI off and the code loaded in time", false, false]
  ])("makes an entry's tasks in its own workspace when the person switches while its lines are read, with %s", async (_, ai, late) => {
    const { store, server, runBodies } = await quickChat();
    server.me.user.ai_enabled = ai;
    server.me.accounts.push({ id: "a2", name: "Club" });
    await store.refresh();
    let load!: () => void;
    const loaded = new Promise<void>((done) => { load = done; });
    const asked = vi.fn(() => loaded);
    loadingChunk(store, asked);
    const sent = store.captureChat.send(BOX);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    await store.flush();
    const switched = store.switchWorkspace("a2");
    if (!late) load();
    await switched;
    load();
    await sent;
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    expect(runBodies()).toEqual([]);

    await store.switchWorkspace("a1");
    await store.flush();
    const [box, ...glue] = server.state.tasks;
    expect(server.state.tasks.map((t: { page_id: string; source_anchor: string }) => [t.page_id, t.source_anchor])).toEqual(Array(3).fill(["p1", "10:00"]));
    expect(box.title).toBe("pack the craft box saturday");
    expect(glue.map((t: { title: string; parent_id?: string }) => [t.title, t.parent_id])).toEqual(late ? [["glue sticks", undefined], ["glue sticks #craft", undefined]] : [["glue sticks", box.id], ["glue sticks", box.id]]);
    store.stop();
  });

  it.each([
    ["the server says which AI it is in time", false, false, true],
    ["the server never says which AI it is", false, true, false],
    ["the titles for the agreed AI never load", true, true, false]
  ])("makes an encrypted entry's tasks once in its own workspace when the person switches and %s", async (_, agreed, late, under) => {
    localStorage.clear();
    const { store, server, runBodies } = await quickChat();
    server.me.accounts.push({ id: "a2", name: "Club" });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");
    if (agreed) {
      saveAutonomy(store, "file", "ask");
      await store.captureChat.send("first");
      store.captureChat.allowAi();
    }
    let answer!: () => void;
    const answered = new Promise<void>((done) => { answer = done; });
    const settings = store.api.aiSettings.bind(store.api);
    const inNote = () => [...store.pages.values()].some((p) => p.body?.includes("glue sticks"));
    const asked = vi.fn();
    const all = store.allNotes.bind(store);
    // Writing the entry into the note waits for the titles too.
    if (agreed) vi.spyOn(store, "allNotes").mockImplementation(() => (inNote() ? (asked(), answered) : all()));
    else vi.spyOn(store.api, "aiSettings").mockImplementation(() => (asked(), answered.then(settings)));
    const sent = store.captureChat.send(BOX);
    await vi.waitFor(() => expect(asked).toHaveBeenCalled());
    expect(inNote()).toBe(true);
    expect(store.captureChat.unkept).toBe(true);
    await store.flush();
    const switched = store.switchWorkspace("a2");
    if (!late) answer();
    await switched;
    answer();
    await sent;
    await store.flush();
    expect(server.state.tasks).toEqual([]);

    await store.switchWorkspace("a1");
    await store.flush();
    const box = "pack the craft box saturday";
    expect(nested(server)).toEqual(under ? [[box, null], ["glue sticks", box], ["glue sticks", box]] : [[box, null], ["glue sticks", null], ["glue sticks #craft", null]]);
    expect(runBodies()).toHaveLength(0);
    store.stop();
  });

  it.each([
    ["the AI on", true],
    ["the AI off", false]
  ])("counts the tasks made when one of an entry's can't be, with %s", async (_, ai) => {
    const { store, server, runBodies } = await quickChat();
    clearUndo();
    server.me.user.ai_enabled = ai;
    await store.refresh();
    const create = store.createTask.bind(store);
    vi.spyOn(store, "createTask").mockImplementationOnce(() => Promise.reject(new Error("No room"))).mockImplementation(create);
    await expect(store.captureChat.send(`${BOX}\n- [ ] buy milk`)).rejects.toThrow("No room");
    await store.flush();
    const box = "pack the craft box saturday";
    expect(nested(server)).toEqual([[box, null], ["glue sticks", box], ["buy milk", null]]);
    expect(store.captureChat.messages[0].tasks).toBe(3);
    expect(runBodies()).toEqual([]);
    if (ai) {
      expect(document.querySelector("#note")?.textContent).toContain("Added 3 tasks");
      await store.updateTask(server.state.tasks[2].id, { notes: "Oat" });
      await undoLast();
      await store.flush();
      expect(nested(server)).toEqual([["buy milk", null]]);
      expect(store.captureChat.messages[0].tasks).toBe(1);
    }
    store.stop();
  });

  it.each([
    ["no task and edited", null, false, "glue gun"],
    ["another task", "old", false, "glue sticks"],
    ["another task whose subtasks are on this device", "old", true, "glue sticks"]
  ])("keeps a subtask on Undo that another client moved under %s", async (_, parent, loaded, title) => {
    const { store, server } = await quickChat();
    clearUndo();
    server.state.tasks.push({ id: "old", title: "plan party", status: "inbox", tags: [] });
    if (loaded) await store.loadSubtasks("old");
    await store.captureChat.send("- [ ] pack the craft box\n  - [ ] glue sticks\n- [ ] buy milk");
    await store.flush();
    await store.sync();
    const glue = server.state.tasks.find((t: { title: string }) => t.title === "glue sticks")!;
    Object.assign(glue, { title, parent_id: parent });
    server.change("Task", { ...glue });
    await store.sync();
    await undoLast();
    await store.flush();
    const kept = [["plan party", null], ["pack the craft box", null], [title, parent && "plan party"]];
    expect(nested(server)).toEqual(kept);
    await redoLast();
    await store.flush();
    expect(nested(server)).toEqual([...kept, ["buy milk", null]]);
    store.stop();
  });

  it("keeps a subtask on Undo that another client moved away before its old parent's subtasks were read again", async () => {
    const { store, server } = await quickChat();
    clearUndo();
    await store.captureChat.send("- [ ] pack the craft box\n  - [ ] glue sticks\n- [ ] buy milk");
    await store.flush();
    const [box, glue] = server.state.tasks;
    server.state.tasks.push({ id: "old", title: "plan party", status: "inbox", tags: [] });
    Object.assign(glue, { title: "glue gun", parent_id: "old" });
    vi.spyOn(store.api, "task").mockResolvedValueOnce({ ...box, subtasks: [] } as never);
    await store.loadSubtasks(box.id);
    await undoLast();
    await store.flush();
    expect(nested(server)).toEqual([["pack the craft box", null], ["glue gun", "plan party"], ["plan party", null]]);
    store.stop();
  });

  it.each([
    ["an indented line's task", 1, ["pack the craft box saturday", null], ["glue sticks", "plan party"]],
    ["a task with its subtask", 0, ["pack the craft box saturday", "plan party"], ["glue sticks", "pack the craft box saturday"]]
  ])("takes back and makes again both tasks when the AI put %s under an older one", async (_, moved, box, glue) => {
    const nesting = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { parent_id: "old" } };
    const { store, server } = await quickChat([nesting], "applies");
    clearUndo();
    const run = store.api.aiRun.bind(store.api);
    vi.spyOn(store.api, "aiRun").mockImplementationOnce((...sent) => {
      // `quickChat` has the first task changed.
      const [first] = server.state.tasks.splice(moved, 1);
      server.state.tasks.unshift(first);
      server.state.tasks.push({ id: "old", title: "plan party", status: "inbox", tags: [] });
      return run(...sent);
    });
    const note = () => document.querySelector("#note")?.textContent;
    const made = () => nested(server).filter(([title]) => title !== "plan party").sort().reverse();
    await store.captureChat.send("- [ ] pack the craft box saturday\n  - [ ] glue sticks");
    await store.flush();
    expect(made()).toEqual([box, glue]);
    await undoLast();
    await store.flush();
    expect(nested(server)).toEqual([["plan party", null]]);
    expect(note()).toContain("Undone: Added 2 tasks");
    await redoLast();
    await store.flush();
    expect(made()).toEqual([box, glue]);
    expect(note()).toContain("Redone: Added 2 tasks");
    expect(store.captureChat.messages[0].tasks).toBe(2);
    store.stop();
  });

  it("makes no second task of a task that the AI's accepted change put under one this device has no list of", async () => {
    const nesting = { id: "a1", tool: "tasks_update", summary: "Change task", arguments: { id: "", parent_id: "old" } };
    const { store, server } = await quickChat([nesting]);
    clearUndo();
    server.state.tasks.push({ id: "old", title: "plan party", status: "inbox", tags: [] });
    await store.captureChat.send("- [ ] buy milk\n- [ ] pay rent");
    await store.flush();
    nesting.arguments.id = server.state.tasks[1].id;
    expect(await store.ai.decide(store.captureChat.messages[0].run!.actions[0], "apply")).toBe(true);
    await undoLast();
    await store.flush();
    expect(nested(server)).toEqual([["plan party", null]]);
    await redoLast();
    await store.flush();
    expect(nested(server)).toEqual([["plan party", null], ["pay rent", null]]);
    expect(document.querySelector("#note")?.textContent).toContain("Redone: Added 1 task");
    expect(store.captureChat.messages[0].tasks).toBe(1);
    store.stop();
  });

  // What the note's dots offer.
  async function offers(store: Store) {
    const screen = pageScreen(store, { page: vi.fn(), newPage: vi.fn(), replace: vi.fn() } as unknown as Nav, "p1");
    // jsdom lays nothing out.
    Range.prototype.getClientRects ??= () => [new DOMRect(10, 10, 1, 16)] as unknown as DOMRectList;
    Range.prototype.getBoundingClientRect ??= () => new DOMRect(10, 10, 1, 16);
    document.body.append(screen.el);
    (await vi.waitFor(() => screen.el.querySelector<HTMLButtonElement>(".mode button[aria-label=Edit]") ?? Promise.reject(new Error("no mode buttons")))).click();
    const names = () => [...screen.el.querySelectorAll(".sg-dots .mark-dot")].flatMap((d) => d.ariaLabel!.replace(/^\d+ suggestions: /, "").split("; "));
    onTestFinished(() => { screen.dispose!(); screen.el.remove(); });
    return { names, close: () => { screen.dispose!(); screen.el.remove(); } };
  }
  const milk = "[ ] buy milk friday 3pm";
  const DENTIST = "Add event: dentist, Fri 6 Nov, 15:00";
  const MILK = "Add event: buy milk, Fri 6 Nov, 15:00";
  const later = { timeout: 5000 };

  it("offers a line again only once it's captured again or Redo made its task, after Undo deleted the task", async () => {
    localStorage.clear();
    const { store, server, storage } = await quickChat();
    clearUndo();
    await store.captureChat.send(`${milk}\ndentist friday 3pm`);
    const note = await offers(store);
    [...document.querySelectorAll<HTMLButtonElement>("#note button")].find((b) => b.textContent === "Undo")!.click();
    await vi.waitFor(() => expect(note.names()).toEqual([DENTIST]), later);
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    expect(server.state.decisions).toMatchObject([{ page_id: "p1", kind: "task", decision: "dismissed", data: { text: "buy milk friday 3pm" } }]);
    expect(store.captureChat.messages[0].tasks).toBe(0);

    // Another device, with the AI off.
    server.me.user.ai_enabled = false;
    const other = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await other.refresh();
    note.close();
    const there = await offers(other);
    await vi.waitFor(() => expect(there.names()).toEqual([DENTIST]), later);
    there.close();
    other.stop();
    server.me.user.ai_enabled = true;

    await redoLast();
    await store.flush();
    expect(server.state.tasks).toMatchObject([{ title: "buy milk friday 3pm", page_id: "p1", source_anchor: "10:00" }]);
    await vi.waitFor(() => expect(server.state.decisions).toEqual([]));
    expect(store.captureChat.messages[0].tasks).toBe(1);

    await undoLast();
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1));
    store.stop();
    // After a reload, a minute later.
    vi.setSystemTime(new Date(2026, 10, 3, 10, 1));
    const again = new Store(storage, { fetch: store.api.fetch as typeof fetch });
    await again.refresh();
    await again.captureChat.send(milk);
    await again.flush();
    await vi.waitFor(() => expect(server.state.decisions).toEqual([]));
    expect(server.state.tasks).toHaveLength(1);
    const last = await offers(again);
    await vi.waitFor(() => expect(last.names()).toEqual([MILK, DENTIST]), later);
    again.stop();
  }, 40_000);

  it("makes the task while the note's dismissals can't be read, and keeps that of an Undo pressed meanwhile", async () => {
    // A note whose dismissals no other test has read.
    const { store, server } = await quickChat([], "answers", "slow");
    clearUndo();
    server.state.decisions.push({ id: "old", page_id: "slow", kind: "task", decision: "dismissed", data: { key: "undone|task|buy milk", text: "buy milk" }, created_at: "2026-11-02T09:00:00Z" });
    let answer!: () => void;
    const { suggestionDecisions } = store.api;
    vi.spyOn(store.api, "suggestionDecisions").mockImplementation(async (page) => {
      await new Promise<void>((done) => { answer = done; });
      return suggestionDecisions.call(store.api, page);
    });
    await store.captureChat.send("rough day\n[ ] buy milk");
    await store.flush();
    expect(server.state.tasks).toHaveLength(1);
    vi.setSystemTime(new Date(2026, 10, 3, 10, 0, 2));
    await undoLast();
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(2));
    answer();
    await vi.waitFor(() => expect(server.state.decisions.map((d: { id: string }) => d.id)).not.toContain("old"));
    expect(server.state.decisions).toHaveLength(1);
    store.stop();
  });

  it("makes the task and shows no error when the note's dismissals can't be read", async () => {
    const { store, server } = await quickChat([], "answers", "unread");
    const read = vi.spyOn(store.api, "suggestionDecisions").mockRejectedValue(new TypeError("Failed to fetch"));
    await store.captureChat.send("rough day\n[ ] buy milk");
    await store.flush();
    expect(server.state.tasks).toHaveLength(1);
    expect(read).toHaveBeenCalled();
    expect(store.captureChat.messages[0]).toMatchObject({ tasks: 1, error: null, failed: null });
    store.stop();
  });

  it("keeps a long line's dismissal in whole characters", async () => {
    const { store, server } = await quickChat();
    clearUndo();
    await store.captureChat.send(`rough day\n[ ] ${"a".repeat(499)}🥛 milk`);
    await undoLast();
    await store.flush();
    await vi.waitFor(() => expect(server.state.decisions).toHaveLength(1));
    const { key, text, about } = server.state.decisions[0].data;
    expect([key, text, about.said]).toEqual([`undone|task|${"a".repeat(499)}`, "a".repeat(499), "a".repeat(499)]);
    store.stop();
  });

  it.each([
    ["stays in the note once Undo deleted its task during the run", true],
    ["leaves the note when the run ends", false]
  ])("a one-line message %s", async (_name, undo) => {
    const { store, server, finish } = await quickChat([], "waits");
    clearUndo();
    const sent = store.captureChat.send("[ ] buy milk");
    await vi.waitFor(() => expect(finish).toHaveBeenCalled());
    if (undo) await undoLast();
    finish.release();
    await sent;
    await store.flush();
    expect(server.state.tasks).toHaveLength(undo ? 0 : 1);
    expect(server.state.pages[0].body.includes("buy milk")).toBe(undo);
    store.stop();
  });

  it("puts a lone checkbox line back in the note when Undo deletes its task, and Redo takes it out again", async () => {
    const { store, server } = await quickChat();
    clearUndo();
    const inNote = () => server.state.pages[0].body.split("[ ] buy milk").length - 1;
    await store.captureChat.send("[ ] buy milk");
    await store.flush();
    expect([server.state.tasks.length, inNote()]).toEqual([1, 0]);
    await undoLast();
    await store.flush();
    expect([server.state.tasks.length, inNote()]).toEqual([0, 1]);
    await redoLast();
    await store.flush();
    expect([server.state.tasks.length, inNote()]).toEqual([1, 0]);
    store.stop();
  });

  it("keeps the parser's task when the AI run fails", async () => {
    const { store, server } = await quickChat([], "fails");
    await store.captureChat.send("- [ ] call mum");
    expect(server.state.tasks.map((t: { title: string }) => t.title)).toEqual(["call mum"]);
    expect(store.captureChat.messages[0].error).toBeTruthy();
    store.stop();
  });

  it("makes no second task when the app reloads while the run is going", async () => {
    const { store, server, storage, captures } = await quickChat([], "hangs");
    void store.captureChat.send("- [ ] call mum");
    await vi.waitFor(() => expect(server.state.tasks).toHaveLength(1));
    store.stop();
    const reloaded = new Store(storage, { fetch: server.fetch });
    await reloaded.refresh();
    await reloaded.flush();
    expect(captures()).toHaveLength(1);
    expect(server.state.tasks).toHaveLength(1);
    reloaded.stop();
  });

  it("leaves checkbox lines to the AI while notes are encrypted", async () => {
    localStorage.clear();
    const { store, captures, runBodies } = await quickChat();
    const keys = keysFor(store);
    keys.ready = async () => {};
    keys.encrypted = () => true;
    await store.captureChat.send("first");
    store.captureChat.allowAi();
    await store.captureChat.send("- [ ] call mum");
    expect(runBodies()).toHaveLength(1);
    expect(captures()).toEqual([]);
    store.stop();
  });
});

describe("capture chat filing", () => {
  const runContext = (ai: { requests: any[] }) => ai.requests.filter((r) => r.method === "POST" && r.path === "/ai/runs").at(-1).body.context;

  it.each([
    ["a sure guess", 0.9, false],
    ["an unsure one, marked as a guess", 0.3, true]
  ])("files %s as a new note in the folder, linked back to its entry", async (_, confidence, guess) => {
    localStorage.clear();
    const { store, server, ai } = await chat([filing("note", "f1", confidence)], [], { pages: [FOLDER] });
    await store.captureChat.send("the dragon steals the crown");
    await store.flush();
    const [message] = store.captureChat.messages;
    const made = server.state.pages.find((p: any) => p.title === "Dragon heist");
    expect(made).toMatchObject({ parent_id: "f1", body: `the dragon steals the crown\n\n[[2026-11-03#${stampOf(message.sent)}]]\n` });
    expect(message.filed).toMatchObject({ kind: "note", guess });
    expect(runContext(ai)).toMatchObject({ file_autonomy: "auto" });
    expect(runContext(ai)).not.toHaveProperty("destinations");
    store.stop();
  });

  it("adds the entry to the end of a note", async () => {
    localStorage.clear();
    const { store, server } = await chat([filing("append", "n1")], [], { pages: [FOLDER, IDEAS] });
    await store.captureChat.send("a heist with a dragon");
    await store.flush();
    const stamp = stampOf(store.captureChat.messages[0].sent);
    expect(server.state.pages.find((p: any) => p.id === "n1").body).toBe(`# Ideas\n\nA lighthouse keeper\n\na heist with a dragon\n\n[[2026-11-03#${stamp}]]\n`);
    store.stop();
  });

  it("gives the entry's own task the project, making no second task", async () => {
    localStorage.clear();
    const { store, server } = await chat([filing("project", "w1")], [], { projects: [{ id: "w1", name: "Wedding", position: 1 }] });
    server.state.tasks = [];
    await store.captureChat.send("- [ ] ask the florist about peonies");
    await store.flush();
    expect(server.state.tasks).toMatchObject([{ title: "ask the florist about peonies", project_id: "w1" }]);
    expect(store.captureChat.messages[0].filed).toMatchObject({ task: { made: false } });
    store.stop();
  });

  it("makes a task from each checkbox line that the server counts, an indented one a subtask of the top task above it", async () => {
    const { cases } = JSON.parse(readFileSync(resolve(__dirname, "../../../crates/aquamarine-core/tests/fixtures/checkbox_lines.json"), "utf8"));
    localStorage.clear();
    const { store, server } = await chat([]);
    server.me.user.ai_enabled = false;
    await store.refresh();
    for (const { name, text, lines, under = lines.map(() => null) } of cases) {
      server.state.tasks = [];
      await store.captureChat.send(text);
      await store.flush();
      const made = server.state.tasks as { id: string; title: string; parent_id?: string }[];
      expect(made.map((t) => t.title), name).toEqual(lines);
      expect(made.map((t) => (t.parent_id ? made.findIndex((p) => p.id === t.parent_id) : null)), name).toEqual(under);
      expect(store.captureChat.messages.at(-1)!.tasks, name).toBe(lines.length);
    }
    store.stop();
  });

  it("makes no task for a project from a line whose task Undo deleted", async () => {
    localStorage.clear();
    clearUndo();
    const { store, server } = await chat([filing("project", "w1")], [], { projects: [{ id: "w1", name: "Wedding", position: 1 }] });
    server.state.tasks = [];
    const run = store.api.aiRun.bind(store.api);
    vi.spyOn(store.api, "aiRun").mockImplementation(async (...sent) => {
      await undoLast();
      return run(...sent);
    });
    await store.captureChat.send("long day\n- [ ] ask the florist about peonies");
    await store.flush();
    expect(server.state.tasks).toEqual([]);
    expect(store.captureChat.messages[0].filed).toBeFalsy();
    await redoLast();
    await store.flush();
    expect(server.state.tasks).toMatchObject([{ title: "ask the florist about peonies" }]);
    store.stop();
  });

  it.each([
    ["files nothing for a task already in the project, so it stays there", "w1", ["t1"], null, "w1"],
    ["puts a task back in its own project on Undo", "w2", ["t1"], true, "w2"],
    ["moves an open task of the same title the entry did not make, making no second one", "w2", [], true, "w2"]
  ])("%s", async (_, own, linked, filedTo, after) => {
    localStorage.clear();
    const projects = [{ id: "w1", name: "Wedding", position: 1 }, { id: "w2", name: "Garden", position: 2 }];
    const server = fakeServer({ today: "2026-11-03", projects, tasks: [{ id: "t1", title: "ask the Florist ", status: "todo", project_id: own }] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: server.fetch });
    await store.refresh();
    const entry = { dailyId: "p1", dailyTitle: "2026-11-03", anchor: "09:00", text: "ask the florist", tasks: linked };
    const filed = await fileEntry(store, { type: "filing", anchor: null, kind: "project", destination_id: "w1", title: "Ask the florist", confidence: 0.9, reason: "" }, entry);
    expect(!!filed || null).toBe(filedTo);
    expect(filed?.task?.made ?? false).toBe(false);
    if (filed) await unfile(store, filed);
    await store.flush();
    expect(server.state.tasks.map((t: any) => [t.id, t.project_id])).toEqual([["t1", after]]);
    store.stop();
  });

  it.each([
    ["into the top-level Recipes folder when there is one", [{ id: "r1", kind: "folder", title: "Recipes", body: "", updated_at: "2026-11-01T10:00:00Z" }], "r1"],
    ["nowhere without the extension or a Recipes folder", [], null]
  ])("files a recipe %s", async (_, pages, parent) => {
    localStorage.clear();
    const { store, server } = await chat([filing("recipe", null)], [], { pages });
    await store.captureChat.send("gran's lemon slice: condensed milk, coconut, biscuits");
    await store.flush();
    const made = server.state.pages.find((p: any) => p.title === "Dragon heist");
    expect(made?.parent_id ?? null).toBe(parent);
    expect(store.captureChat.messages[0].filed ?? null).toEqual(parent ? expect.objectContaining({ kind: "recipe" }) : null);
    store.stop();
  });

  it.each([
    ["sends only the words typed with a photo to the AI", "the view from the ridge", ["the view from the ridge"]],
    ["starts no run for a photo sent alone", "", []]
  ])("%s", async (_, caption, prompts) => {
    localStorage.clear();
    const { store, ai, body } = await chat([]);
    const photo = new NodeFile([new Uint8Array([137, 80, 78, 71])], "ridge.png", { type: "image/png" }) as unknown as File;
    await store.captureChat.sendFiles([photo], caption);
    await store.flush();
    expect(ai.requests.filter((r: any) => r.method === "POST" && r.path === "/ai/runs").map((r: any) => r.body.prompt)).toEqual(prompts);
    expect(body()).toContain("![[ridge.png]]");
    store.stop();
  });

  it("makes a task in the project when the entry made none", async () => {
    localStorage.clear();
    const { store, server } = await chat([filing("project", "w1")], [], { projects: [{ id: "w1", name: "Wedding", position: 1 }] });
    await store.captureChat.send("ask the florist about peonies");
    await store.flush();
    expect(server.state.tasks.find((t: any) => t.title === "Dragon heist")).toMatchObject({ project_id: "w1", page_id: "p1" });
    store.stop();
  });

  const EDITED = "This was edited after the change, so undo would lose that edit.";
  // Files an entry as a new task, in the tray or from an entry held for the sweep.
  async function filedTask(held = false) {
    localStorage.clear();
    document.getElementById("note")?.replaceChildren();
    const { store, server } = await chat([filing("project", "w1")], [], { projects: [{ id: "w1", name: "Wedding", position: 1 }] });
    store.addEventListener("refused", (e) => notice({ kind: "failed", text: (e as CustomEvent<string>).detail }));
    if (held) saveAutonomy(store, "file", "suggest");
    const c = store.captureChat;
    await c.send("ask the florist about peonies");
    if (held) await c.addFiling(c.toFile[0].key);
    await store.flush();
    const key = held ? c.toFile[0].key : c.messages[0].id;
    const made = server.state.tasks.find((t: any) => t.title === "Dragon heist");
    onTestFinished(() => store.stop());
    return {
      store, server, id: made.id as string,
      undo: () => (held ? c.dismissFiling(key) : c.unfileMessage(key)),
      filed: () => !!(held ? c.toFile[0] : c.messages[0])?.filed,
      left: () => server.state.tasks.filter((t: any) => t.id === made.id || t.parent_id === made.id).map((t: any) => t.title),
      elsewhere: () => { server.state.tasks.push({ id: "s1", title: "Mine", status: "inbox", parent_id: made.id }); },
      note: () => document.getElementById("note")?.textContent ?? "",
      skipped: () => suggestionCounts(store).file?.skipped ?? 0,
      undone: () => server.state.decisions.filter((d: any) => d.decision === "undone").length,
      reloaded: async () => { const next = new CaptureChat(store); await next.restoreToFile(); return next.toFile.map((t) => !!t.filed); }
    };
  }

  it.each([
    ["added here", false, async ({ store, id }) => { await store.createTask({ title: "Mine", parent_id: id }); }],
    ["finished", false, async ({ store, id }) => {
      await store.loadSubtasks(id);
      await store.completeTask((await store.createTask({ title: "Mine", parent_id: id })).id);
    }],
    ["added offline", false, async ({ store, server, id }) => {
      server.state.down = true;
      await store.createTask({ title: "Mine", parent_id: id });
    }],
    ["added on another device", false, async ({ elsewhere }) => elsewhere()],
    ["added on another device as the delete is sent", true, async ({ store, elsewhere }) => {
      const send = store.api.deleteTask.bind(store.api);
      vi.spyOn(store.api, "deleteTask").mockImplementationOnce((...sent) => { elsewhere(); return send(...sent); });
    }]
  ] as [string, boolean, (f: Awaited<ReturnType<typeof filedTask>>) => Promise<void>][])("keeps the filed task on Undo when it has a subtask %s", async (_, held, add) => {
    const f = await filedTask(held);
    await add(f);
    for (let press = 0; press < 2; press++) {
      // The run in Needs you keeps its line for this answer.
      if (held) expect(await f.undo()).toBe(false);
      else await f.undo();
      expect(f.note()).toContain(EDITED);
      expect(f.filed()).toBe(true);
      expect(f.store.tasks.has(f.id)).toBe(true);
    }
    f.server.state.down = false;
    await f.store.flush();
    expect(f.left()).toEqual(["Dragon heist", "Mine"]);
  });

  it.each([["in the tray", false], ["in Needs you", true]])("brings the filing back %s when the server refuses an Undo made offline", async (_, held) => {
    const f = await filedTask(held);
    f.server.state.down = true;
    await f.undo();
    expect(f.filed()).toBe(false);
    f.elsewhere();
    // The try made offline may still be ending.
    await f.store.flush();
    f.server.state.down = false;
    await f.store.flush();
    expect(f.note()).toContain(EDITED);
    expect(f.filed()).toBe(true);
    expect(f.store.tasks.has(f.id)).toBe(true);
    expect(f.left()).toEqual(["Dragon heist", "Mine"]);
    if (held) await vi.waitFor(async () => expect(await f.reloaded()).toEqual([true]));

    // It counts as undone only once an Undo holds.
    expect(f.skipped()).toBe(0);
    f.server.state.tasks = f.server.state.tasks.filter((t: any) => t.id !== "s1");
    await f.undo();
    expect(f.left()).toEqual([]);
    expect(f.skipped()).toBe(1);
    await vi.waitFor(() => expect(f.undone()).toBe(1));
    if (held) await vi.waitFor(async () => expect(await f.reloaded()).toEqual([]));
  });

  it.each([403, 422])("says the server's own reason when it refuses the Undo of a filed task with %s", async (status) => {
    const f = await filedTask();
    vi.spyOn(f.store.api, "deleteTask").mockRejectedValue(new ApiError(status, "This token can't delete tasks."));
    await f.undo();
    expect(f.note()).toContain("This token can't delete tasks.");
    expect(f.note()).not.toContain(EDITED);
    expect(f.filed()).toBe(true);
    expect(f.store.tasks.has(f.id)).toBe(true);
  });

  it.each([["in the tray", false]])("deletes the filed task once when Undo is pressed twice %s", async (_, held) => {
    const f = await filedTask(held);
    await Promise.all([f.undo(), f.undo()]);
    await f.undo();
    expect(f.left()).toEqual([]);
    expect(f.filed()).toBe(false);
    expect(f.note()).not.toContain(EDITED);
    expect(f.server.state.requests.filter((r) => r.method === "DELETE")).toHaveLength(1);
  });

  it.each([
    ["suggest", 1],
    ["off", 0]
  ] as const)("files nothing with filing set to %s, holding it for the sweep only on suggest", async (autonomy, held) => {
    localStorage.clear();
    const { store, server, ai } = await chat([filing("note", "f1")], [], { pages: [FOLDER] });
    saveAutonomy(store, "file", autonomy);
    await store.captureChat.send("the dragon steals the crown");
    await store.flush();
    expect(server.state.pages.some((p: any) => p.title === "Dragon heist")).toBe(false);
    expect(store.captureChat.messages[0].filed ?? null).toBeNull();
    expect(store.captureChat.toFile).toHaveLength(held);
    expect(runContext(ai).file_autonomy).toBe(autonomy);
    store.stop();
  });

  it("keeps an entry held for filing through a reload, and not once it's dismissed", async () => {
    localStorage.clear();
    const { store } = await chat([filing("note", "f1")], [], { pages: [FOLDER] });
    saveAutonomy(store, "file", "suggest");
    await store.captureChat.send("the dragon steals the crown");
    await store.flush();
    const reload = async () => { const next = new CaptureChat(store); await next.restoreToFile(); return next.toFile.map((f) => f.block.title); };
    await vi.waitFor(async () => expect(await reload()).toEqual(["Dragon heist"]));
    await store.captureChat.dismissFiling(store.captureChat.toFile[0]!.key);
    await vi.waitFor(async () => expect(await reload()).toEqual([]));
    store.stop();
  });

  it("sends folder and note titles in an encrypted workspace once allowed, and seals the filed note", async () => {
    localStorage.clear();
    const server = fakeServer({ today: "2026-11-03" });
    const provider = { id: "p1", name: "Claude", kind: "anthropic", endpoint: "https://api.anthropic.com", selected: true };
    const ai = fakeAi(server, [], { blocks: [filing("note", null)], aiProviders: [provider] });
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
    server.me.user.ai_enabled = true;
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");

    await store.captureChat.send("first");
    store.captureChat.allowAi();
    await store.captureChat.send("the dragon steals the diary");
    await store.flush();
    expect(runContext(ai).destinations).toContainEqual(expect.objectContaining({ title: "Diary" }));
    const filed = store.captureChat.messages[1].filed!;
    const row = server.state.pages.find((p: any) => p.id === store.serverId(filed.pageId!));
    expect(row).toMatchObject({ ciphertext: expect.any(String), title: null, body: null });
    store.stop();
  });
});
