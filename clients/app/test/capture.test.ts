import { describe, it, expect } from "vitest";
import { Store } from "../src/store";
import { keysFor } from "../src/collection_keys";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";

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

    store.captureChat.allowAi();
    await store.captureChat.send("then a walk");
    expect(runs()).toHaveLength(1);
    store.stop();
  });
});

async function chat(blocks: unknown[], actions: unknown[] = []) {
  const server = fakeServer({ today: "2026-11-03", pages: [{ id: "p1", title: "2026-11-03", body: "", updated_at: "2026-11-03T10:00:00Z" }] });
  const ai = fakeAi(server, actions, { blocks });
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: ai.fetch });
  server.me.user.ai_enabled = true;
  await store.refresh();
  const body = () => server.state.pages.find((p: any) => p.id === "p1").body as string;
  return { store, body, ai };
}

const task = (id: string, title: string) => ({ id, tool: "tasks_create", summary: `Create task “${title}”`, arguments: { title } });

describe("capture chat messages that make tasks", () => {
  it.each([
    ["a one-line message that made one task leaves the note", "call mum tomorrow", [task("a1", "Call mum")], false],
    ["a second line keeps it", "rough day at work\ncall mum tomorrow", [task("a1", "Call mum")], true],
    ["a second task keeps it", "call mum and book the dentist", [task("a1", "Call mum"), task("a2", "Book the dentist")], true]
  ])("%s", async (_, text, actions, kept) => {
    const { store, body } = await chat([], actions);
    await store.captureChat.send(text);
    await store.flush();
    expect(body().includes("call mum")).toBe(kept);
    store.stop();
  });
});

describe("capture chat conversations", () => {
  it("starts a new conversation after 25 messages", async () => {
    const { store, ai } = await chat([]);
    for (let n = 1; n <= 26; n++) await store.captureChat.send(`note ${n}`);
    const runs = ai.requests.filter((r: { method: string; path: string }) => r.method === "POST" && r.path === "/ai/runs");
    expect(runs.map((r: { body: { conversation_id?: string } }) => r.body.conversation_id)).toEqual([undefined, ...Array(24).fill("r1"), undefined]);
    store.stop();
  }, 20_000);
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

  it("keeps a message the AI didn't flag", async () => {
    const { store, body } = await chat([{ type: "text", text: "Sounds like a good day." }]);
    await store.captureChat.send("went for a long walk by the river");
    await store.flush();
    expect(store.captureChat.messages[0]).toMatchObject({ leftOut: false, written: expect.any(String) });
    expect(body()).toContain("went for a long walk by the river");
    store.stop();
  });
});
