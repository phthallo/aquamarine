import { beforeAll, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import * as cc from "../src/collection_crypto";
import { CORE } from "../src/collection_keys";
import { startSealedTask } from "../src/browser_drive";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

// A browser task in a workspace with end-to-end encrypted notes: the app runs
// it against the extension's own connection (clients/extension), and the
// server between them records all it is sent.
const SHOP = "https://shop.example/lamp";
const SECRET = "Marmalade lamp 49.90";

type Tasks = { connect: (id: string, key: string, last: string, on: Record<string, (...args: any[]) => void>, secret: string) => { send: (type: string, data?: object) => void; close: () => void } };
let tasks: Tasks;
let relay: (method: string, path: string, body?: unknown) => Promise<unknown>;
beforeAll(async () => {
  Object.assign(globalThis, {
    AquamarineLogins: { scrub: (value: unknown) => value },
    AquamarineApi: {
      request: (method: string, path: string, body: unknown) => relay(method, path, body),
      fetch: (method: string, path: string) => relay(method, path)
    }
  });
  // @ts-expect-error a plain script, which sets a global
  await import("../../extension/connection.js");
  tasks = (globalThis as unknown as { AquamarineTasks: Tasks }).AquamarineTasks;
});

const call = (id: string, name: string, args: unknown) => ({ type: "tool_use", id, name, input: args });

describe("a browser task that the app runs", () => {
  it("sends page text to the model only, and what it kept of it sealed", async () => {
    const server = fakeServer();
    server.me.user.ai_enabled = true;
    const ai = fakeAi(server, [], { saved: true });
    const answers = [
      [call("a", "open", { url: SHOP, note: "Opening the shop" })],
      [call("b", "read", { tab: "t1" })],
      [call("c", "save_card", { name: "Lamp", url: SHOP, amounts: [{ label: "Item", amount: 49.9, currency: "EUR", source: `${SECRET} EUR` }] }),
        call("d", "finish", { summary: `Found: ${SECRET}` })]
    ];
    const toModel: string[] = [];
    const toServer: string[] = [];
    const waiting: { seq: number; sealed: string }[] = [];
    let push: (event: string) => void = () => {};
    let ended: any = null;
    const kept: Record<string, any> = {};
    let wake: () => void = () => {};
    const heard = () => ({ messages: waiting, connected: true, started: true, ended: !!ended, title: "Lamp price", sites: [{ url: SHOP, ticked: true }], own: ["https://s"], key_version: 1 });
    const events = new ReadableStream<Uint8Array>({ start: (c) => { push = (text) => c.enqueue(new TextEncoder().encode(text)); } });
    relay = async (method, path, body) => {
      if (method === "GET") return new Response(events);
      toServer.push(JSON.stringify(body));
      waiting.push({ seq: waiting.length + 1, sealed: (body as { sealed: string }).sealed });
      wake();
      return null;
    };
    const fetch = async (input: unknown, init: RequestInit = {}) => {
      const url = new URL(String(input));
      const body = init.body ? JSON.parse(String(init.body)) : null;
      if (url.host === "api.anthropic.com") {
        toModel.push(String(init.body));
        return Response.json({ content: answers.shift(), stop_reason: "tool_use" });
      }
      const path = url.pathname.replace("/api/v1", "");
      if (path === "/ai/settings") return Response.json({ providers: [{ id: "p1", kind: "anthropic", base_url: "https://api.anthropic.com", selected: true }] });
      if (path === "/ai/providers/p1/key") return Response.json({ kind: "anthropic", base_url: "https://api.anthropic.com", model: "m", api_key: "k" });
      if (!path.startsWith("/browser/tasks")) return ai.fetch(input as string, init);
      toServer.push(String(init.body));
      if (path === "/browser/tasks") return Response.json({ id: RUN, status: "running", actions: [] });
      for (const event of body.events ?? []) push(`event: ${event.name}\ndata: ${JSON.stringify({ id: event.id, sealed: event.sealed })}\n\n`);
      for (const name of ["panel", "cards"]) if (body[name]) kept[name] = body[name];
      if (body.end) { ended = body.end; wake(); }
      if (body.wait && !ended && !waiting.some((m) => m.seq > body.after)) await new Promise<void>((done) => { wake = done; setTimeout(done, 300); });
      return Response.json({ ...heard(), messages: waiting.filter((m) => m.seq > body.after) });
    };
    const RUN = crypto.randomUUID();
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch: fetch as typeof globalThis.fetch });
    await store.refresh();
    const { pagesKey } = await encryptPages(server, store, "Lunch with Anna");

    const { fragment } = await startSealedTask(store, { prompt: "What does the lamp cost?" });
    expect(fragment).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    const steps: string[] = [];
    const tab = tasks.connect(RUN, "key", "", {
      online: () => {}, over: (why: string) => { steps.push(`over ${why}`); },
      event: (_name: string, data: { id: string; name: string; note?: string }) => {
        steps.push(data.note ?? data.name);
        const page = { tab: "t1", url: SHOP, title: "Lamp" };
        const value = data.name === "read" ? { ...page, read: "r1", text: `${SECRET} EUR`, more: false, unread_frames: [], above: 0, below: 0 } : data.name === "finish" ? {} : page;
        tab.send("result", { action: data.id, ok: true, value });
      }
    }, fragment.slice(1));
    tab.send("ready", { sites: ["shop.example"], permissions: { sites: "ask", send: "ask", commit: "ask", sign_in: "ask", delete: "ask", pay: "never" } });
    await vi.waitFor(() => expect(ended).toBeTruthy());

    expect(steps).toEqual(["Opening the shop", "read", "finish"]);
    expect(toModel.at(-1)).toContain(SECRET);
    expect(toModel.at(-1)).toContain("<outside_text");
    for (const text of ["Marmalade", "Opening the shop", "49.9"]) expect(toServer.filter((body) => body.includes(text))).toEqual([]);

    const open = async (sealed: { id: string; ciphertext: string }) => JSON.parse(await cc.decrypt(pagesKey, sealed.ciphertext, cc.recordAad("a1", CORE, "pages", sealed.id, 1))).data;
    expect(ended.reason).toBe("finished");
    expect(await open(ended.reply)).toEqual({ reply: `Found: ${SECRET}` });
    const cards = await open(kept.cards);
    expect(cards.summary).toBe("Add 1 result to a new canvas “Lamp price”");
    expect(cards.arguments.cards[0]).toContain("49.90 EUR");
    expect((await open(kept.panel)).sites[0]).toMatchObject({ site: "shop.example", step: "Read the page" });
    tab.close();
  });
});
