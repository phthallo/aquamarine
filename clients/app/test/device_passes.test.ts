import { beforeEach, describe, expect, it, vi } from "vitest";
import { Store } from "../src/store";
import * as cc from "../src/collection_crypto";
import { CORE } from "../src/collection_keys";
import { runDueWorkflows } from "../src/device_workflows";
import { fakeAi, fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";
import { keepRefused } from "../src/sealed_corrections";
import type { AiAction } from "../src/types";

// A rule pass that the server left for a device, as it can't read the notes.
const LINE = "Ask Priya about Venue options";

async function workspace(earlier: unknown[] = []) {
  const server = fakeServer();
  const ai = fakeAi(server, [], { saved: true });
  const sent: { path: string; body: any }[] = [];
  const due = { id: "w1", name: "Link gardener", since: "2026-10-01T00:00:00Z", pass: { run_id: "r1", tool: "notes_garden_links", earlier } };
  const fetch: typeof ai.fetch = async (input: unknown, init?: any) => {
    const url = new URL(String(input));
    const path = url.pathname.replace("/api/v1", "");
    if (path === "/workflows/due") return Response.json(url.searchParams.get("passes") && !url.searchParams.get("had")!.split(",").includes("r1") ? [structuredClone(due)] : []);
    if ((init?.method ?? "GET") !== "GET") sent.push({ path, body: init.body ? JSON.parse(init.body) : null });
    if (path === "/ai/runs/r1/sealed_changes") return Response.json({ actions: [], save: [] });
    if (path.endsWith("/encryption/pages/records")) return Response.json(server.state.pages.filter((p: any) => p.ciphertext).map(({ id, updated_at, ciphertext, key_version }: any) => ({ id, updated_at, ciphertext, key_version })));
    return ai.fetch(input, init);
  };
  const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
  await store.refresh();
  const { id, pagesKey } = await encryptPages(server, store, LINE);
  const target = crypto.randomUUID();
  const ciphertext = await cc.encrypt(pagesKey, JSON.stringify({ title: "Venue options", body: "Town hall" }), cc.recordAad("a1", CORE, "pages", target, 1));
  server.state.pages.push({ id: target, title: null, ciphertext, key_version: 1, tags: [], links: [], updated_at: "2026-09-01T00:00:00Z" });
  await store.refresh();
  sent.length = 0;
  const open = async (sealed: { id: string; ciphertext: string }) => JSON.parse(await cc.decrypt(pagesKey, sealed.ciphertext, cc.recordAad("a1", CORE, "pages", sealed.id, 1))).data;
  const seal = async (data: unknown) => {
    const key = crypto.randomUUID();
    return { id: key, key_version: 1, ciphertext: await cc.encrypt(pagesKey, JSON.stringify({ data }), cc.recordAad("a1", CORE, "pages", key, 1)) };
  };
  return { store, sent, id, due, open, seal };
}

describe("a rule pass over encrypted notes", () => {
  beforeEach(() => localStorage.clear());

  it("sends what it found sealed, and only once", async () => {
    const { store, sent, id, open } = await workspace();
    await runDueWorkflows(store);
    await runDueWorkflows(store);
    expect(sent.map((s) => s.path)).toEqual(["/ai/runs/r1/sealed_changes"]);
    const { body } = sent[0]!;
    expect(JSON.stringify(body)).not.toMatch(/Priya|Venue/);
    expect(body).toMatchObject({ earlier: 0, changes: [{ tool: "notes_replace_line", page_id: id, may_save: true }] });
    expect(await open(body.changes[0].sealed)).toEqual({
      summary: "Link “Venue options” to Venue options",
      arguments: { line: LINE, text: "Ask Priya about [[Venue options]]", link: "Venue options" }
    });
  });

  it("sends nothing for a link it proposed before, nor while it can't open what that was", async () => {
    const { store, sent, id, due, seal } = await workspace();
    const before = { tool: "notes_replace_line", waiting: false, at: "2026-10-02T00:00:00Z", arguments: { id } };
    due.pass.earlier = [{ ...before, sealed: { id: crypto.randomUUID(), key_version: 9, ciphertext: "v1.a.b" } }];
    await runDueWorkflows(store);
    expect(localStorage.getItem("aquamarine.passes-had")).toBeNull();
    due.pass.earlier = [{ ...before, sealed: await seal({ summary: "Link", arguments: { link: "Venue options" } }) }];
    await runDueWorkflows(store);
    expect(localStorage.getItem("aquamarine.passes-had")).toBe('["r1"]');
    expect(sent).toEqual([]);
  });

  it("leaves out a change that the member refused elsewhere, whose words the server never gets", async () => {
    const { store, sent, id } = await workspace();
    await keepRefused(store, { tool: "notes_replace_line", summary: "Edit", arguments: { id, line: LINE, text: "Ask Priya about [[Venue options]]" } } as unknown as AiAction);
    await vi.waitFor(() => expect(sent).toHaveLength(1));
    expect(JSON.stringify(sent[0])).not.toMatch(/Priya|Venue/);
    await runDueWorkflows(store);
    expect(sent).toHaveLength(1);
    expect(localStorage.getItem("aquamarine.passes-had")).toBe('["r1"]');
  });
});
