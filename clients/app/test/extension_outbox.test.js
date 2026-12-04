import { describe, it, expect, vi, beforeAll } from "vitest";

// The browser extension's api.js, run against an in-memory extension storage.
const stored = {};
// "down" fails the fetch, "failing" answers 503, "up" answers.
let server = "down";
const sent = [];
beforeAll(async () => {
  vi.stubGlobal("chrome", {
    storage: {
      local: {
        get: async (keys) => Object.fromEntries(keys.filter((k) => k in stored).map((k) => [k, structuredClone(stored[k])])),
        set: async (values) => { Object.assign(stored, structuredClone(values)); }
      }
    }
  });
  vi.stubGlobal("fetch", async (url, init) => {
    if (server === "down") throw new TypeError("Failed to fetch");
    if (server === "failing") return new Response("{}", { status: 503 });
    const body = JSON.parse(init.body);
    sent.push([new URL(url).pathname, init.headers["X-Aquamarine-Account"], body]);
    if (body.title === "Refused") return new Response(JSON.stringify({ error: "invalid" }), { status: 422 });
    return new Response(JSON.stringify({ id: "t1", tasks: [{ id: "t1" }] }), { status: 201 });
  });
  Object.assign(stored, { server: "https://s", token: "tok", account: "a1" });
  await import("../../extension/api.js");
});

describe("browser extension offline captures", () => {
  it("keeps captures made while the server is down or failing and sends them in order to their own workspace once it is back, dropping one it refuses", async () => {
    const api = globalThis.AquamarineApi;
    expect(await api.capture("Buy milk")).toBeNull();
    expect(await api.createTask({ title: "Refused" })).toBeNull();
    server = "failing";
    expect(await api.createTask({ title: "Read later", notes: "https://example.com" })).toBeNull();
    await api.save({ account: "a2" });
    expect(await api.capture("Other workspace")).toBeNull();
    expect(await api.waiting()).toBe(4);

    await expect(api.flush()).rejects.toThrow("http_503");
    expect(await api.waiting()).toBe(4);

    server = "up";
    await api.flush();
    expect(sent.map(([path, account, body]) => [path, account, body.text || body.title])).toEqual([["/api/v1/captures", "a2", "Other workspace"]]);
    await api.save({ account: "a1" });
    await api.flush();
    expect(sent.map(([path, account, { id, ...rest }]) => [path, account, rest, typeof id])).toEqual([
      ["/api/v1/captures", "a2", { text: "Other workspace", source: "extension" }, "string"],
      ["/api/v1/captures", "a1", { text: "Buy milk", source: "extension" }, "string"],
      ["/api/v1/tasks", "a1", { title: "Refused" }, "string"],
      ["/api/v1/tasks", "a1", { title: "Read later", notes: "https://example.com" }, "string"]
    ]);
    expect(new Set(sent.map(([, , body]) => body.id)).size).toBe(4);
    expect(await api.waiting()).toBe(0);
    expect(await api.capture("Online")).toMatchObject({ tasks: [{ id: "t1" }] });
  });
});
