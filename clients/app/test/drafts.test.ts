// Draft notes from a local model's run where notes are end-to-end
// encrypted: this device writes the note itself, sealed and marked as a
// draft, so the model's text never reaches the server unsealed.
import { describe, it, expect, vi } from "vitest";
import { Store } from "../src/store";
import { fakeServer, memoryStorage } from "./fake_server.js";
import { encryptPages } from "./account_key_fixture";

const pathOf = (url: RequestInfo | URL) => new URL(String(url)).pathname.replace(/^\/api\/v1/, "");
const json = (body: unknown, status = 200) => Promise.resolve(Response.json(body, { status }));
const toolCall = (name: string, args: unknown) => ({
  choices: [{ index: 0, finish_reason: "tool_calls", message: { role: "assistant", content: null, tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: JSON.stringify(args) } }] } }]
});
const said = (text: string) => ({ choices: [{ index: 0, finish_reason: "stop", message: { role: "assistant", content: text } }] });

describe("draft notes", () => {
  it("writes a local model's new note here, sealed and as a draft, where notes are encrypted", async () => {
    const server = fakeServer({ providerKey: { kind: "openai", base_url: "http://localhost:11434/v1", model: "llama3.1", api_key: null } });
    const answers = [toolCall("notes_create", { title: "Run of show", body: "MARK-BODY 09:00 Doors" }), said("Made it.")];
    const toServer: string[] = [];
    let finished = false;
    const fetch = async (url: RequestInfo | URL, init: RequestInit = {}) => {
      const href = String(url);
      if (href.startsWith("http://localhost:11434/")) return json(answers.shift() ?? said("Done."));
      if (init.body) toServer.push(`${pathOf(url)} ${String(init.body)}`);
      const path = pathOf(url);
      const body = init.body ? JSON.parse(init.body as string) : null;
      const running = { id: "r1", conversation_id: "r1", prompt: "Make a run of show", reply: null, status: finished ? "done" : "running", error: null, question: null, actions: [], created_at: "2026-12-18T00:00:00Z" };
      if (path === "/live") return json({ error: "not found" }, 404);
      if (path === "/ai/runs" && init.method === "POST") {
        return json({ ...running, device_loop: { run_id: "r1", instructions: body.prompt, system_prompt: "You are helpful.", provider_id: "p1", tools: [{ name: "notes_create", description: "Create a note.", input_schema: { type: "object", properties: { title: { type: "string" }, body: { type: "string" } } } }] } }, 202);
      }
      if (path === "/ai/runs/r1/tool_calls") return json({ results: [] });
      if (path === "/ai/runs/r1/finish") {
        finished = true;
        return json({ ...running, status: "done", reply: "Made it." });
      }
      if (path === "/ai/runs/r1") return json(running);
      if (path.endsWith("/encryption/pages/records")) {
        return json(server.state.pages.filter((p: { ciphertext?: string }) => p.ciphertext).map(({ id, updated_at, ciphertext, key_version }: Record<string, unknown>) => ({ id, updated_at, ciphertext, key_version })));
      }
      return server.fetch(href, init);
    };
    const store = new Store(memoryStorage({ server: "https://s", token: "tok", account: "a1" }), { fetch });
    await store.refresh();
    await encryptPages(server, store, "Lunch with Anna");

    expect(await store.ai.ask("Make a run of show", {})).toBe(true);
    await vi.waitFor(() => expect(finished).toBe(true));

    const made = server.state.pages.find((p: { draft?: boolean }) => p.draft);
    expect(made).toMatchObject({ draft: true, title: null, body: null });
    expect(made.ciphertext).toBeTruthy();
    expect(toServer.filter((sent) => sent.includes("MARK-BODY"))).toEqual([]);
    expect(toServer.some((sent) => sent.startsWith("/ai/runs/r1/tool_calls"))).toBe(false);
    store.stop();
  });
});
