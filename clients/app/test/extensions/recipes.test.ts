// @vitest-environment jsdom
// The community Recipes extension, run by the real host against the fake
// server: "Add to a list" and its Undo.
import { describe, it, expect, vi } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";
import { Store } from "../../src/store";
import { fakeServer, memoryStorage } from "../fake_server.js";
import { ExtensionHost } from "../../src/extensions/host";
import { inlineSandbox } from "../../src/extensions/sandbox";

vi.mock("../../src/platform.js", () => ({ openExternal: vi.fn(), localFs: () => null, inTauri: () => false, clientKind: () => "web" }));

const COMMUNITY = resolve(fileURLToPath(import.meta.url), "../../../../../community");
const communityFetch = (url: string) => Promise.resolve(new Response(readFileSync(resolve(COMMUNITY, new URL(url).pathname.replace(/^\/extensions\//, "")), "utf8")));

describe("Recipes", () => {
  // `older`: a server or app that makes the task without `subtasks`.
  it.each([["in one request", false, 1], ["one by one on an app older than that", true, 4]])("adds the ingredients to a list %s, in order, and Undo removes them", async (_, older, requests) => {
    const server = fakeServer({});
    const recipe = crypto.randomUUID();
    server.state.records.push({ id: recipe, extension_id: "recipes", collection: "recipes", tags: [], data: { name: "Pancakes", steps: [{ instruction: "Mix" }] } });
    const creates: any[] = [];
    const fetch = ((url: string, init?: RequestInit) => {
      if (init?.method !== "POST" || !new URL(url).pathname.endsWith("/tasks")) return server.fetch(url, init as any);
      const { subtasks, ...body } = JSON.parse(String(init.body));
      creates.push(body);
      return server.fetch(url, { ...init, body: JSON.stringify(older ? body : { ...body, subtasks }) } as any);
    }) as typeof globalThis.fetch;
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    const host = new ExtensionHost(store, { fetch: communityFetch as typeof globalThis.fetch, sandbox: inlineSandbox });
    await host.load();
    await host.install((await host.index()).find((e) => e.id === "recipes")!);
    await host.enable("recipes");
    await vi.waitFor(() => expect(host.views()).toHaveLength(1));

    const line = ["2 eggs", "Flour", "2 eggs"];
    const outcome = await host.viewAction("recipes", "recipes", "list", { line }, recipe);
    expect(outcome.toast).toMatchObject({ text: "3 added to the list" });
    expect(creates).toHaveLength(requests);
    const task = server.state.tasks.find((t: any) => t.title === "Pancakes");
    const added = () => server.state.tasks.filter((t: any) => t.parent_id === task.id).map((t: any) => t.title);
    expect(added()).toEqual(line);

    const { undo } = outcome.toast as unknown as { undo: { action: string; value: string } };
    await host.viewAction("recipes", "recipes", undo.action, { value: undo.value }, recipe);
    expect(added()).toEqual([]);
    expect(server.state.tasks.some((t: any) => t.id === task.id)).toBe(false);
  });
});
